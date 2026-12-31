'use strict'; // @test area=architecture layer=root kind=guard
// THE VENDOR BUILD'S CHECK MODES (scripts/_vendor-build): rebuilding a given SDK commit and comparing it with what is committed.
//
// `build.js --from-src --commit <sha> --check` and `sdk-codes.js --check --commit <sha>` must answer "do the committed files
// come from this commit?" without a second installed checkout and without touching the checkout they read: the commit's own files
// are taken out of git (sdk-at-commit.js) into a scratch folder, and the comparison names every file, the commit and every code
// that differs. These cases hold the parts that run without esbuild: the materialisation, the comparison and the refusals.

const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs');

const BUILD_DIR = path.join(PLUGIN_ROOT, 'scripts', '_vendor-build');
const { resolveCommit, materialise, materialiseSdk } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/sdk-at-commit.js');
const {
  checkDifferences, committedState, bodyRecord, codeListText, pinText, CORE_FILE, NODE_FILE, NOTICES_FILE, CODES_TABLE, VENDOR, PCF_VENDOR, PCF_COPIES, PIN_FILE,
} = require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js');
const { codeTableDifferences } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/sdk-codes.js');
const { readSdkTsconfig } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-dts.js');
const shippedBuildsModule = require('../../../../../../plugins/model-apps/scripts/_vendor-build/shipped-builds.js');
const {
  shippedBuilds, shippedEntries, shippedBuildsRead, pinnedErrorNames, errorNamesDigest, loadFromCommit, SHIPPED_BUILDS_FILE, RECORDS_DIR,
} = shippedBuildsModule;
const { errorNameDifferences } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/error-names.js');
const { identityAliasesFrom } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/compiler-evidence.js');
const { LABEL_KEY } = require('../helpers/shipped-compiler-identity.js');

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

// A committed state and the rebuild that reproduces it: the provenance, the files' banner-less bodies, the code table's text, the
// files on disk, the PCF copies and the pin's text, each as checkDifferences reads them (build-sdk.js committedState).
const rec = (sha, bytes) => ({ sha256: sha, bytes });
const clone = (value) => JSON.parse(JSON.stringify(value));
function reproduced() {
  const files = { [CORE_FILE]: rec('1', 10), [NODE_FILE]: rec('2', 20), 'x.d.ts': rec('3', 30) };
  const codes = { A_CODE: { message: 'First.', thrown: true }, B_CODE: { message: 'Second.', thrown: false } };
  const pin = { A_CODE: { message: 'First.' } };
  const provenance = { commit: 'aaa', builtAt: '2026-01-01T00:00:00.000Z', esbuildVersion: '0.1.0', files, identityAliases: [] };
  const bodies = { [CORE_FILE]: rec('b1', 8), [NODE_FILE]: rec('b2', 18), 'x.d.ts': rec('3', 30) };
  const pcf = { [CORE_FILE]: rec('1', 10), [NOTICES_FILE]: rec('n', 7), 'cds-maker-sdk.provenance.json': rec('p', 5) };
  return {
    recorded: clone({ provenance, bodies, codesText: codeListText('aaa', codes), onDisk: files, pcf, pinText: pinText(pin) }),
    built: clone({ provenance: { ...provenance, builtAt: '2026-02-02T00:00:00.000Z' }, bodies, codes: { sdkCommit: 'aaa', codes }, pcf, pin }),
  };
}

test('checkDifferences names the commit, every differing file - saying whether it differs past its banner - and every changed code', () => {
  const { recorded, built: same } = reproduced();
  assert.deepEqual(checkDifferences(recorded, same), []);
  const built = clone(same);
  built.provenance.commit = 'bbb';
  built.provenance.files[CORE_FILE] = rec('9', 11);
  built.provenance.files[NODE_FILE] = rec('8', 21);
  built.bodies[NODE_FILE] = rec('b8', 19);
  built.codes = { sdkCommit: 'bbb', codes: { A_CODE: { message: 'First!', thrown: true }, C_CODE: { message: 'Third.', thrown: true } } };
  built.pin = { A_CODE: { message: 'First!' }, C_CODE: { message: 'Third.' } };
  assert.deepEqual(checkDifferences(recorded, built), [
    'commit: recorded aaa, built bbb',
    `${CORE_FILE}: recorded 1 (10 bytes), built 9 (11 bytes); the same without the leading banner comment`,
    `${NODE_FILE}: recorded 2 (20 bytes), built 8 (21 bytes); it differs past the leading banner comment too`,
    "pin: A_CODE: the pinned row differs from the SDK's",
    'pin: C_CODE: thrown by the SDK, missing from the pinned table',
    'codes: sdkCommit: recorded aaa, built bbb',
    'codes: A_CODE: the row differs',
    'codes: B_CODE: recorded, not built',
    'codes: C_CODE: built, not recorded',
  ]);
  assert.deepEqual(codeTableDifferences(JSON.parse(recorded.codesText), built.codes), checkDifferences(recorded, built).filter((l) => l.startsWith('codes: ')).map((l) => l.slice(7)));
  // The committed files themselves are held to their PROVENANCE record too: a vendored file edited (or missing) without a rebuild
  // is a difference even when the rebuild matches the record.
  const edited = { ...clone(recorded), onDisk: { [CORE_FILE]: rec('1', 10), [NODE_FILE]: rec('7', 20) } };
  assert.deepEqual(checkDifferences(edited, same), [
    `${NODE_FILE}: the committed file is 7 (20 bytes), cds-maker-sdk.provenance.json records 2 (20 bytes)`,
    'x.d.ts: the committed file is nothing, cds-maker-sdk.provenance.json records 3 (30 bytes)',
  ]);
});

// Fail closed: every committed artifact is compared whatever shape it is in. A missing, unreadable, non-JSON or wrongly shaped one is
// a difference, never a comparison skipped because a value was falsy.
test('checkDifferences fails closed: a missing, non-JSON or wrongly shaped artifact, field or entry is a difference', () => {
  const { recorded, built } = reproduced();
  const check = (change) => { const r = clone(recorded); change(r); return checkDifferences(r, built); };
  const cases = [
    ['no provenance', (r) => { r.provenance = null; }, 'cds-maker-sdk.provenance.json: the committed record is missing or not a JSON object'],
    ['a provenance that is an array', (r) => { r.provenance = []; }, 'cds-maker-sdk.provenance.json: the committed record is missing or not a JSON object'],
    ['a provenance with no file table', (r) => { delete r.provenance.files; }, `${CORE_FILE}: the committed file is 1 (10 bytes), cds-maker-sdk.provenance.json records nothing`],
    ['a file record of the wrong type', (r) => { r.provenance.files[CORE_FILE] = { sha256: 1, bytes: '10' }; }, `${CORE_FILE}: the committed file is 1 (10 bytes), cds-maker-sdk.provenance.json records nothing`],
    ['another tool version', (r) => { r.provenance.esbuildVersion = '0.2.0'; }, 'esbuildVersion: the rebuild records another value than cds-maker-sdk.provenance.json'],
    ['an added field', (r) => { r.provenance.allowUnreproducible = true; }, 'allowUnreproducible: the rebuild records another value than cds-maker-sdk.provenance.json'],
    ['no aliases', (r) => { delete r.provenance.identityAliases; }, 'identityAliases: the rebuild records another value than cds-maker-sdk.provenance.json'],
    ['no build time', (r) => { delete r.provenance.builtAt; }, 'builtAt: cds-maker-sdk.provenance.json records no time'],
    ['a build time that is no time', (r) => { r.provenance.builtAt = 'yesterday'; }, 'builtAt: cds-maker-sdk.provenance.json records no time'],
    ['no files read', (r) => { delete r.onDisk; }, `${CORE_FILE}: the committed file is nothing, cds-maker-sdk.provenance.json records 1 (10 bytes)`],
    ['a file read of the wrong type', (r) => { r.onDisk[CORE_FILE] = { sha256: '1', bytes: '10' }; }, `${CORE_FILE}: the committed file is nothing, cds-maker-sdk.provenance.json records 1 (10 bytes)`],
    ['no PCF copies read', (r) => { delete r.pcf; }, `pcf ${CORE_FILE}: the committed copy is nothing, the vendored file is 1 (10 bytes)`],
    ['a PCF copy missing', (r) => { delete r.pcf['cds-maker-sdk.provenance.json']; }, 'pcf cds-maker-sdk.provenance.json: the committed copy is nothing, the vendored file is p (5 bytes)'],
    ['a PCF copy changed', (r) => { r.pcf[CORE_FILE] = rec('0', 9); }, `pcf ${CORE_FILE}: the committed copy is 0 (9 bytes), the vendored file is 1 (10 bytes)`],
    ['an extra PCF copy', (r) => { r.pcf['extra.cjs'] = rec('e', 1); }, 'pcf extra.cjs: the committed copy is e (1 bytes), the vendored file is nothing'],
    ['no pin', (r) => { r.pinText = null; }, 'pin: the committed file is missing'],
    ['a pin that is not JSON', (r) => { r.pinText = '{'; }, 'pin: the committed file is not a JSON table'],
    ['a pin of null', (r) => { r.pinText = 'null\n'; }, 'pin: the committed file is not a JSON table'],
    ['a pin of false', (r) => { r.pinText = 'false\n'; }, 'pin: the committed file is not a JSON table'],
    ['a pin that is an array', (r) => { r.pinText = '[]\n'; }, 'pin: the committed file is not a JSON table'],
    ['an empty pin', (r) => { r.pinText = '{}\n'; }, 'pin: A_CODE: thrown by the SDK, missing from the pinned table'],
    ['a pin row of the wrong type', (r) => { r.pinText = pinText({ A_CODE: { message: 1 } }); }, "pin: A_CODE: the pinned row differs from the SDK's"],
    ['a pin with an extra code', (r) => { r.pinText = pinText({ A_CODE: { message: 'First.' }, Z_CODE: { message: 'Gone.' } }); }, 'pin: Z_CODE: pinned, but not a thrown code of the SDK'],
    ['a pin row changed', (r) => { r.pinText = pinText({ A_CODE: { message: 'Old.' } }); }, "pin: A_CODE: the pinned row differs from the SDK's"],
    ['the same pin in other text', (r) => { r.pinText = JSON.stringify({ A_CODE: { message: 'First.' } }); }, 'pin: the committed file is not the text the build writes'],
    ['no code table', (r) => { r.codesText = null; }, 'codes: the committed file is missing'],
    ['a code table of null', (r) => { r.codesText = 'null'; }, 'codes: the committed file is not a JSON table'],
    ['a code table with no codes', (r) => { r.codesText = '{"sdkCommit":"aaa"}'; }, 'codes: the committed code table has no table of codes'],
    ['a code table whose codes are an array', (r) => { r.codesText = '{"sdkCommit":"aaa","codes":[]}'; }, 'codes: the committed code table has no table of codes'],
    ['a code missing', (r) => { r.codesText = codeListText('aaa', { A_CODE: { message: 'First.', thrown: true } }); }, 'codes: B_CODE: built, not recorded'],
    ['an extra code', (r) => { const c = JSON.parse(r.codesText); c.codes.Z_CODE = { message: 'Z.', thrown: false }; r.codesText = codeListText('aaa', c.codes); }, 'codes: Z_CODE: recorded, not built'],
    ['a code row changed', (r) => { const c = JSON.parse(r.codesText); c.codes.B_CODE.thrown = 'no'; r.codesText = codeListText('aaa', c.codes); }, 'codes: B_CODE: the row differs'],
  ];
  for (const [what, change, line] of cases) assert.ok(check(change).includes(line), `${what}: ${JSON.stringify(check(change))}`);
});

// The shipped builds (shipped-builds.json, newest first) are read from their commits with git and held to their pins (shipped-builds.js):
// a vendor build lists each one's identity as an alias decided against itself, and keeps the newest one's error-constructor names.
// Nothing of a shipped build is rebuilt, and nothing is read from an installed toolchain or the working tree but the list and the
// committed record: the commits must be in the object store (the workflow fetches them by hash, fetch-shipped-builds).
const { SHIPPED_IDENTITY, SHIPPED_PLUGIN_COMMIT } = require('../helpers/shipped-compiler-identity.js');
const vendoredProvenance = () => JSON.parse(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.provenance.json'), 'utf8'));
// This build's identity as a new turn stores it: the plugin's own host module over the committed vendor folder (as build-sdk.js run).
const currentIdentity = () => JSON.parse(JSON.stringify(require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'genpage-compiler-identity.js'))
  .vendoredCompiler((name) => JSON.parse(fs.readFileSync(path.join(VENDOR, ...name.split('/')), 'utf8'))).bundledCompilerIdentity()));

test('the shipped builds, read from their commits alone, give the committed alias, its evidence and verdict, and the exact error-constructor table', () => {
  const listed = shippedBuilds();
  assert.ok(listed.length >= 1 && listed.every((c) => /^[0-9a-f]{40}$/.test(c)), listed.join(', '));
  // Every file the reader opens through fs, by path. Git reads the object store itself.
  const opened = [];
  const spied = ['readFileSync', 'existsSync', 'statSync', 'lstatSync', 'openSync', 'readdirSync'];
  const saved = Object.fromEntries(spied.map((name) => [name, fs[name]]));
  for (const name of spied) fs[name] = function spy(file, ...rest) { opened.push(path.resolve(String(file))); return saved[name].call(this, file, ...rest); };
  let shipped;
  try {
    shipped = shippedBuildsRead();
  } finally {
    Object.assign(fs, saved);
  }
  const records = shippedEntries().filter((e) => e.errorConstructorNamesFrom === 'record').map((e) => path.join(RECORDS_DIR, `${e.pluginCommit}.json`));
  assert.deepEqual([...new Set(opened)].sort(), [SHIPPED_BUILDS_FILE, ...records].map((p) => path.resolve(p)).sort(), 'only the list and the committed records are read from the working tree');
  assert.deepEqual(shipped.map((s) => s.pluginCommit), listed);

  // The released build's full stored identity, read from its commit, and its evidence; against this build, the committed aliases
  // and their verdicts, exactly.
  const provenance = vendoredProvenance();
  const released = shipped.find((s) => s.pluginCommit === SHIPPED_PLUGIN_COMMIT);
  assert.deepEqual(released.identity, { ...SHIPPED_IDENTITY });
  assert.deepEqual(released.evidence, { coreSha256: SHIPPED_IDENTITY.sdkCoreSha256, nodeSha256: SHIPPED_IDENTITY.sdkNodeSha256, typescriptVersion: SHIPPED_IDENTITY.typescriptVersion, typescriptSha256: SHIPPED_IDENTITY.typescriptSha256 });
  const aliases = identityAliasesFrom(shipped, { identity: currentIdentity(), evidence: provenance.compilerEvidence });
  assert.deepEqual(aliases, provenance.identityAliases);
  assert.deepEqual(aliases.filter((a) => require('node:util').isDeepStrictEqual(a.identity, { ...SHIPPED_IDENTITY })).map((a) => a.compileEquivalent), [false]);

  // The newest shipped build's record is the constructor table this build keeps, entry for entry; the build measured its own names
  // independently (provenance errorConstructorNames, which --check reproduces) and they are the same.
  const table = shipped[0].errorNames;
  assert.equal(Object.keys(table).length, 36);
  assert.deepEqual(table, provenance.errorConstructorNames);
  assert.deepEqual(errorNameDifferences(table, provenance.errorConstructorNames), []);
  assert.equal(errorNamesDigest(table), shippedEntries()[0].errorConstructorNamesSha256);
});

// A scratch copy of the list and the records folder, changed, for shippedBuildsRead({ file, recordsDir }).
function shippedCopy(changeList = (list) => list, changeRecords = () => {}) {
  const root = makeTempDir('vendor-check-shipped-');
  const recordsDir = path.join(root, 'records');
  fs.cpSync(RECORDS_DIR, recordsDir, { recursive: true });
  changeRecords(recordsDir);
  const file = path.join(root, 'shipped-builds.json');
  fs.writeFileSync(file, JSON.stringify(changeList(JSON.parse(fs.readFileSync(SHIPPED_BUILDS_FILE, 'utf8')))));
  return { file, recordsDir };
}
const withEntry = (change) => (list) => ({ shipped: [change({ ...list.shipped[0] }), ...list.shipped.slice(1)] });
const flipHex = (hex) => `${hex[0] === '0' ? '1' : '0'}${hex.slice(1)}`;

test('a shipped build whose commit or core digest is not the pinned one, or whose record is missing, is refused', () => {
  const legacy = shippedEntries().find((e) => e.pluginCommit === SHIPPED_PLUGIN_COMMIT);
  assert.equal(legacy.errorConstructorNamesFrom, 'record');
  const refused = (copy, pattern, what) => assert.throws(() => shippedBuildsRead(copy), pattern, what);
  // A commit the object store does not have, and one it has that is not the release (this checkout's own commit: another core).
  refused(shippedCopy(withEntry((e) => ({ ...e, pluginCommit: 'f'.repeat(40) }))), /the shipped build f{40} is not a commit in /, 'an unknown commit');
  const head = git(REPO_ROOT, 'rev-parse', 'HEAD');
  refused(shippedCopy(withEntry((e) => ({ ...e, pluginCommit: head }))), new RegExp(`the shipped build ${head}'s core cds-maker-sdk\\.core\\.cjs is [0-9a-f]{64}, not the pinned ${legacy.coreSha256}`), 'another commit');
  refused(shippedCopy(withEntry((e) => ({ ...e, coreSha256: flipHex(e.coreSha256) }))), /'s core \S+ is ffb551be[0-9a-f]{56}, not the pinned 0fb551be/, 'another core digest');
  // The record: missing, or looked for in a provenance that never recorded one.
  refused(shippedCopy(undefined, (dir) => fs.rmSync(path.join(dir, `${legacy.pluginCommit}.json`))), new RegExp(`record error-names/${legacy.pluginCommit}\\.json is missing`), 'no record');
  refused(shippedCopy(withEntry((e) => ({ ...e, errorConstructorNamesFrom: 'provenance' }))), /provenance records no errorConstructorNames/, 'a provenance without names');
  refused(shippedCopy(withEntry((e) => ({ ...e, errorConstructorNamesSha256: flipHex(e.errorConstructorNamesSha256) }))), /error-constructor record is d3b9bc1d[0-9a-f]{56}, not the pinned 03b9bc1d/, 'another record digest');
  refused(shippedCopy(undefined, (dir) => fs.writeFileSync(path.join(dir, `${legacy.pluginCommit}.json`), '{')), SyntaxError, 'a record that is not JSON');
  // The list itself: each entry exactly its four keys in their shapes, each commit once, at least one.
  for (const [what, change, pattern] of [
    ['no build', () => ({ shipped: [] }), /lists no shipped build/],
    ['no list', () => ({}), /lists no shipped build/],
    ['an extra key', withEntry((e) => ({ ...e, note: 'x' })), /is not \{ coreSha256, errorConstructorNamesFrom, errorConstructorNamesSha256, pluginCommit \}/],
    ['a missing key', withEntry(({ coreSha256, ...e }) => e), /is not \{ coreSha256/],
    ['an abbreviated commit', withEntry((e) => ({ ...e, pluginCommit: e.pluginCommit.slice(0, 12) })), /is not a full commit/],
    ['an upper-case commit', withEntry((e) => ({ ...e, pluginCommit: e.pluginCommit.toUpperCase() })), /is not a full commit/],
    ['a short core digest', withEntry((e) => ({ ...e, coreSha256: e.coreSha256.slice(1) })), /the coreSha256 of .* is not a sha256/],
    ['a record digest that is not hex', withEntry((e) => ({ ...e, errorConstructorNamesSha256: 'g'.repeat(64) })), /the errorConstructorNamesSha256 of .* is not a sha256/],
    ['an unknown source', withEntry((e) => ({ ...e, errorConstructorNamesFrom: 'measured' })), /neither "record" nor "provenance"/],
    ['a commit twice', (list) => ({ shipped: [list.shipped[0], list.shipped[0]] }), /lists a commit twice/],
  ]) refused(shippedCopy(change), pattern, what);
});

// Every one-entry change to the legacy record, generated: an entry omitted, renamed or added, and each of the three names of each entry
// changed, emptied, nulled or given a sibling field. Each is refused by the pin, whether it is in the committed record or repeated in a
// provenance the reader is handed; one that is pinned anew is a record the build's own measurement then disagrees with.
test('a changed, omitted or extra error-constructor entry fails, even when the candidate provenance repeats the change', () => {
  const legacy = shippedEntries().find((e) => e.pluginCommit === SHIPPED_PLUGIN_COMMIT);
  const original = JSON.parse(fs.readFileSync(path.join(RECORDS_DIR, `${legacy.pluginCommit}.json`), 'utf8'));
  const measured = vendoredProvenance().errorConstructorNames;
  assert.deepEqual(pinnedErrorNames(legacy, {}), original);
  const digests = Object.keys(original);
  const mutations = [];
  const clone = () => JSON.parse(JSON.stringify(original));
  for (const digest of digests) {
    mutations.push([`omit ${digest.slice(0, 8)}`, (r) => { delete r[digest]; }]);
    mutations.push([`rename ${digest.slice(0, 8)}`, (r) => { r[flipHex(digest)] = r[digest]; delete r[digest]; }]);
    for (const field of ['spelling', 'instanceName', 'instanceConstructorName']) {
      mutations.push([`${field} of ${digest.slice(0, 8)} changed`, (r) => { r[digest][field] += 'X'; }]);
      mutations.push([`${field} of ${digest.slice(0, 8)} emptied`, (r) => { r[digest][field] = ''; }]);
      mutations.push([`${field} of ${digest.slice(0, 8)} null`, (r) => { r[digest][field] = null; }]);
    }
    mutations.push([`a field added to ${digest.slice(0, 8)}`, (r) => { r[digest].identity = 'x'; }]);
  }
  mutations.push(['an extra entry', (r) => { r['e'.repeat(64)] = { ...r[digests[0]] }; }]);
  mutations.push(['an extra entry with a key that is no digest', (r) => { r.SampleError = { ...r[digests[0]] }; }]);
  assert.equal(mutations.length, digests.length * 12 + 2);
  const recordsDir = makeTempDir('vendor-check-records-');
  let repinnedChecked = 0;
  for (const [what, mutate] of mutations) {
    const altered = clone();
    mutate(altered);
    fs.writeFileSync(path.join(recordsDir, `${legacy.pluginCommit}.json`), JSON.stringify(altered));
    // The committed record changed, and the candidate's provenance saying the same is not consulted.
    assert.throws(() => pinnedErrorNames(legacy, { recordsDir, provenance: { errorConstructorNames: altered } }), /error-constructor record is (malformed|[0-9a-f]{64}, not the pinned)/, what);
    // A later release whose provenance carries its names: the same change in that provenance is refused by its pin.
    assert.throws(() => pinnedErrorNames({ ...legacy, errorConstructorNamesFrom: 'provenance' }, { provenance: { errorConstructorNames: altered } }), /error-constructor record is (malformed|[0-9a-f]{64}, not the pinned)/, `${what}, in a provenance`);
    // Pinned anew, a well-formed change is read as pinned, and the names the build measures for this SDK are not it.
    let repinned;
    try { repinned = errorNamesDigest(altered); } catch { continue; }
    assert.deepEqual(pinnedErrorNames({ ...legacy, errorConstructorNamesSha256: repinned }, { recordsDir }), altered, what);
    assert.notDeepEqual(errorNameDifferences(altered, measured), [], what);
    repinnedChecked += 1;
  }
  assert.equal(repinnedChecked, digests.length * 5 + 1, 'every well-formed change was also checked pinned anew');
  // A record digest is of the canonical JSON: the committed file's whitespace and line endings do not move it.
  fs.writeFileSync(path.join(recordsDir, `${legacy.pluginCommit}.json`), JSON.stringify(original, null, 2).replace(/\n/g, '\r\n'));
  assert.deepEqual(pinnedErrorNames(legacy, { recordsDir }), original);
});

// The module a shipped commit's identity comes from is evaluated from that commit's blobs: what it requires comes from the same commit,
// inside its plugin tree, or is a Node built-in; a package, a path outside the plugin, a file the commit does not have, or a read of
// a file beside it on disk, is refused.
test('a shipped commit\'s module is evaluated from its own blobs: a package, a path outside its plugin tree or a file on disk is refused', () => {
  const commit = 'c'.repeat(40);
  const blobs = {
    'plugins/model-apps/scripts/host/entry.js': "const b = require('./b'); const data = require('../vendor/data.json'); const p = require('node:path');\nmodule.exports = { b, data, join: typeof p.join, file: __filename };\n",
    'plugins/model-apps/scripts/host/b.js': "module.exports = 'from the commit';\n",
    'plugins/model-apps/scripts/vendor/data.json': '{ "value": 1 }\n',
    'plugins/model-apps/scripts/host/package.js': "require('typescript');\n",
    'plugins/model-apps/scripts/host/outside.js': "require('../../../other/x.js');\n",
    'plugins/other/x.js': 'module.exports = 1;\n',
    'plugins/model-apps/scripts/host/missing.js': "require('./gone');\n",
    'plugins/model-apps/scripts/host/absolute.js': `require(${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'host', 'genpage-compiler-identity.js'))});\n`,
    'plugins/model-apps/scripts/host/beside.js': "require('node:fs').readFileSync(require('node:path').join(__dirname, 'b.js'));\n",
  };
  const reader = { commit, has: (p) => Object.prototype.hasOwnProperty.call(blobs, p), blob: (p) => Buffer.from(blobs[p]) };
  const loaded = loadFromCommit(reader, 'plugins/model-apps/scripts/host/entry.js');
  assert.deepEqual({ ...loaded, file: undefined }, { b: 'from the commit', data: { value: 1 }, join: 'function', file: undefined });
  assert.ok(loaded.file.includes(`shipped-build-${commit}`) && !fs.existsSync(loaded.file), loaded.file);
  for (const [entry, pattern] of [
    ['package.js', /requires "typescript", which is not in its plugin tree/],
    ['outside.js', /requires "\.\.\/\.\.\/\.\.\/other\/x\.js", which is not in its plugin tree/],
    ['missing.js', /requires "\.\/gone", which is not in its plugin tree/],
    ['absolute.js', /which is not in its plugin tree/],
    ['beside.js', /ENOENT/],
  ]) assert.throws(() => loadFromCommit(reader, `plugins/model-apps/scripts/host/${entry}`), pattern, entry);
});

// One entry point keeps every copy of a vendor build together: the PCF plugin's copies of the core and its provenance, and the engine's
// pin of the safe codes. A check reads them from disk as they are (committedState) and holds each to the build, so neither can be left
// behind by a rebuild. These cases are the real committed artifacts, copied and then altered one at a time.
// The real committed artifacts copied to a scratch folder, the rebuild that reproduces them (read independently of committedState:
// the byte-exact files by their raw bytes, the git-text provenance with CRLF folded to LF), and `alter(file, change)`, which copies
// them afresh, applies one change and returns the check's differences.
function committedCopy() {
  const root = makeTempDir('vendor-check-committed-');
  const dirs = { vendor: path.join(root, 'vendor'), pcfVendor: path.join(root, 'pcf'), codesFile: path.join(root, 'codes.json'), pinFile: path.join(root, 'pin.json') };
  const copy = () => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.cpSync(VENDOR, dirs.vendor, { recursive: true });
    fs.mkdirSync(dirs.pcfVendor, { recursive: true });
    for (const n of PCF_COPIES) fs.copyFileSync(path.join(PCF_VENDOR, n), path.join(dirs.pcfVendor, n));
    fs.copyFileSync(CODES_TABLE, dirs.codesFile);
    fs.copyFileSync(PIN_FILE, dirs.pinFile);
  };
  copy();
  const names = Object.keys(JSON.parse(fs.readFileSync(path.join(dirs.vendor, 'cds-maker-sdk.provenance.json'), 'utf8')).files);
  // The rebuild that reproduces them: what the committed files say, read independently of committedState.
  const committedNow = committedState(names);
  const table = JSON.parse(fs.readFileSync(CODES_TABLE, 'utf8'));
  const built = {
    provenance: committedNow.provenance, bodies: committedNow.bodies, codes: table, pin: JSON.parse(fs.readFileSync(PIN_FILE, 'utf8')),
    pcf: Object.fromEntries(PCF_COPIES.map((n) => {
      const raw = fs.readFileSync(path.join(VENDOR, n));
      const bytes = n.endsWith('.json') ? Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : raw;
      return [n, { sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }];
    })),
  };
  const alter = (file, change) => {
    copy();
    const next = change(fs.readFileSync(file, 'utf8'), fs.readFileSync(file));
    if (next === null) fs.rmSync(file); else fs.writeFileSync(file, next);
    return checkDifferences(committedState(names, dirs), built);
  };
  copy();
  return { dirs, names, built, alter };
}

test('a check of the real committed artifacts names each one altered: a vendored file, a PCF copy, the provenance, the pin, the codes', () => {
  const { dirs, names, built, alter } = committedCopy();
  assert.deepEqual(checkDifferences(committedState(names, dirs), built), [], 'the committed artifacts are their own build');
  const prov = path.join(dirs.vendor, 'cds-maker-sdk.provenance.json');
  const json = (edit) => (text) => { const v = JSON.parse(text); edit(v); return `${JSON.stringify(v, null, 2)}\n`; };
  const cases = [
    ['the vendored core', path.join(dirs.vendor, CORE_FILE), (t) => t.replace(/.$/s, ' ')],
    ['the vendored core, missing', path.join(dirs.vendor, CORE_FILE), () => null],
    ['the PCF core copy', path.join(dirs.pcfVendor, CORE_FILE), (t) => `${t} `],
    ['the PCF provenance copy', path.join(dirs.pcfVendor, 'cds-maker-sdk.provenance.json'), (t) => t.replace('"builtAt": "', '"builtAt": "1')],
    ['the PCF provenance copy, missing', path.join(dirs.pcfVendor, 'cds-maker-sdk.provenance.json'), () => null],
    ['the provenance, not JSON', prov, (t) => t.slice(1)],
    ['the provenance, missing', prov, () => null],
    ['the prior evidence of an alias', prov, json((p) => { p.identityAliases[0].evidence.prior.coreSha256 = '0'.repeat(64); })],
    ['the current evidence of an alias', prov, json((p) => { p.identityAliases[0].evidence.current.nodeSha256 = '0'.repeat(64); })],
    ['the identity of an alias', prov, json((p) => { p.identityAliases[0].identity.sdkCoreSha256 = '0'.repeat(64); })],
    ['the verdict of an alias', prov, json((p) => { p.identityAliases[0].compileEquivalent = !p.identityAliases[0].compileEquivalent; })],
    ['the aliases, removed', prov, json((p) => { delete p.identityAliases; })],
    ['the compile evidence', prov, json((p) => { p.compilerEvidence.coreSha256 = '0'.repeat(64); })],
    ['the PCF notices copy, missing', path.join(dirs.pcfVendor, NOTICES_FILE), () => null],
    ['the bundled packages', prov, json((p) => { p.bundledPackages = {}; })],
    ['the third-party packages', prov, json((p) => { p.thirdPartyPackages = {}; })],
    ['the pin, one row', dirs.pinFile, json((p) => { const k = Object.keys(p)[0]; p[k].message = `${p[k].message} `; })],
    ['the pin, null', dirs.pinFile, () => 'null\n'],
    ['the pin, missing', dirs.pinFile, () => null],
    ['the code table, one row', dirs.codesFile, json((c) => { const k = Object.keys(c.codes)[0]; c.codes[k].message = 'changed'; })],
    ['the code table, an array', dirs.codesFile, () => '[]\n'],
  ];
  for (const [what, file, change] of cases) assert.notDeepEqual(alter(file, change), [], what);
});

// Raw bytes for the byte-exact files (build-sdk.js LF_TEXT): every vendored SDK file (`-text` in vendor/.gitattributes) and the PCF
// copy of the core is held byte for byte, so each generated byte-level change to any of them - line endings converted (all, one, a
// lone CR), a byte-order mark, the final newline lost or doubled, trailing whitespace, a byte changed at the start, the middle and
// the end - is a difference. The git-text provenance is held as text: its line endings converted is not a difference (a Windows
// checkout does exactly that), while any change to its text still is.
test('a check holds every byte-exact vendored file and copy to its raw bytes, and the git-text provenance to its text', () => {
  const { dirs, names, alter } = committedCopy();
  const attributes = fs.readFileSync(path.join(VENDOR, '.gitattributes'), 'utf8');
  const byteExact = [...names.map((n) => path.join(dirs.vendor, n)), ...PCF_COPIES.filter((n) => !n.endsWith('.json')).map((n) => path.join(dirs.pcfVendor, n))];
  assert.deepEqual(names.filter((n) => !new RegExp(`^${n.replace(/\./g, '\\.')} -text$`, 'm').test(attributes)), [], 'each vendored SDK file is -text in vendor/.gitattributes');
  assert.ok(byteExact.length >= 4, byteExact.join(', '));
  const flip = (at) => (_t, raw) => { const b = Buffer.from(raw); const i = Math.min(b.length - 1, Math.floor(b.length * at)); b[i] ^= 0x01; return b; };
  const mutations = {
    'every line ending made CRLF': (text) => text.replace(/\n/g, '\r\n'),
    'one line ending made CRLF': (text) => text.replace('\n', '\r\n'),
    'a lone CR before the end': (text) => `${text.slice(0, -1)}\r${text.slice(-1)}`,
    'a byte-order mark': (_t, raw) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), raw]),
    'the final newline lost': (_t, raw) => raw.subarray(0, raw.length - 1),
    'the final newline doubled': (_t, raw) => Buffer.concat([raw, Buffer.from('\n')]),
    'trailing whitespace': (text) => text.replace('\n', ' \n'),
    'a byte at the start': flip(0), 'a byte in the middle': flip(0.5), 'a byte at the end': flip(1),
  };
  let count = 0;
  for (const file of byteExact) {
    for (const [what, change] of Object.entries(mutations)) {
      const differences = alter(file, change);
      assert.notDeepEqual(differences, [], `${path.basename(path.dirname(file))}/${path.basename(file)}: ${what}`);
      count += 1;
    }
  }
  assert.equal(count, byteExact.length * Object.keys(mutations).length);
  for (const file of [path.join(dirs.vendor, 'cds-maker-sdk.provenance.json'), path.join(dirs.pcfVendor, 'cds-maker-sdk.provenance.json')]) {
    assert.deepEqual(alter(file, (text) => text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')), [], `${file}: CRLF`);
    assert.deepEqual(alter(file, (text) => text.replace(/\r\n/g, '\n')), [], `${file}: LF`);
    assert.notDeepEqual(alter(file, (text) => text.replace('"commit": "', '"commit": "0')), [], `${file}: its text changed`);
  }
});

// The aliases a check compares are computed again from the shipped builds it rebuilds, never read from the record it checks: an
// alias edited in the committed provenance - either side's digests, its identity, its verdict, or its absence - is a difference.
test('a check recomputes the aliases, so any edit to a committed alias is a difference', () => {
  const H = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
  const evidence = (tag) => ({ coreSha256: H(`core${tag}`), nodeSha256: H(`node${tag}`), typescriptVersion: '5.8.3', typescriptSha256: H(`ts${tag}`) });
  const identity = { kind: 'bundled', [LABEL_KEY]: 'v0', sdkCoreSha256: H('1'), sdkNodeSha256: H('2'), typescriptVersion: '5.8.3', typescriptSha256: H('3') };
  const current = { identity: { ...identity, [LABEL_KEY]: undefined, sdkCoreSha256: H('4') }, evidence: evidence('new') };
  const aliases = identityAliasesFrom([{ identity, evidence: evidence('old') }], current);
  const { recorded, built } = reproduced();
  const check = (committed) => checkDifferences({ ...recorded, provenance: { ...recorded.provenance, identityAliases: committed } },
    { ...built, provenance: { ...built.provenance, identityAliases: aliases } });
  assert.deepEqual(check(JSON.parse(JSON.stringify(aliases))), []);
  const edit = (change) => { const copy = JSON.parse(JSON.stringify(aliases)); change(copy); return copy; };
  for (const [what, committed] of [
    ['the prior core digest', edit((a) => { a[0].evidence.prior.coreSha256 = '0'.repeat(64); })],
    ['the current Node adapters digest', edit((a) => { a[0].evidence.current.nodeSha256 = '0'.repeat(64); })],
    ['the current TypeScript version', edit((a) => { a[0].evidence.current.typescriptVersion = '5.8.4'; })],
    ['the identity', edit((a) => { a[0].identity.sdkCoreSha256 = '0'.repeat(64); })],
    ['the verdict', edit((a) => { a[0].compileEquivalent = !a[0].compileEquivalent; })],
    ['the alias itself', []],
  ]) {
    assert.deepEqual(check(committed), ['identityAliases: the rebuild records another value than cds-maker-sdk.provenance.json'], what);
  }
});

test('bodyRecord drops only the leading /*! … */ banner, so a banner-only change is told apart from a change to the code', () => {
  const a = bodyRecord('/*!\n * one\n */\nvar x=1;\n');
  assert.deepEqual(bodyRecord('/*!\n * two, longer\n */\nvar x=1;\n'), a);
  assert.deepEqual(bodyRecord(Buffer.from('/*!\r\n * two\r\n */\r\nvar x=1;\n')), a, 'the banner goes with the line ending after it');
  // The body is held to its raw bytes: a line ending converted is a change to the code.
  assert.notDeepEqual(bodyRecord('/*!\n * one\n */\nvar x=1;\r\n'), a);
  assert.notDeepEqual(bodyRecord('/*!\n * one\n */\nvar x=2;\n'), a);
  assert.notDeepEqual(bodyRecord('var x=1;\n'), bodyRecord('/* plain */var x=1;\n'));
});

const node = (args, env = {}) => spawnSync(process.execPath, args, { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });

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

// Retired switches: the version switch once chose the split build over a single-file bundle that is no longer vendored, then changed
// nothing; --prior, --prior-deps and --prior-adapter-private-copy named a shipped build's checkout and tools to rebuild, and a shipped
// build is now read from its commit instead. build.js refuses each before it reads anything. Any other flag it does not know is
// handled as before: not read. A write or a check needs no checkout of a shipped build: it reads them from their commits.
test('build.js refuses its retired switches, a commit without --from-src, and a code-table path outside the checkout, and still ignores other flags it does not know', () => {
  const sdk = insideARepository('vendor-check-flags-');
  const run = (...args) => node([path.join(BUILD_DIR, 'build.js'), '--sdk', sdk, ...args], inNoRepository(sdk));
  // `sdk` is an empty folder, so the build goes no further than looking for the SDK's entry (or refusing the arguments first).
  const noEntry = /^SDK entry not found: .*index\.js\r?\n$/;
  for (const [args, message] of [
    [[], noEntry],
    [['--check'], noEntry],
    [['--check', '--out', makeTempDir('vendor-check-flags-out-')], noEntry],
    [['--out', makeTempDir('vendor-check-flags-out-')], noEntry],
    [['--from-src', '--commit', 'HEAD', '--deps', sdk, '--out', makeTempDir('vendor-check-flags-out-')], /^REFUSING: not a commit of /],
    [['--commit', 'HEAD', '--out', makeTempDir('vendor-check-flags-out-')], /--commit builds from the commit's sources/],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, message);
    assert.equal(r.stdout, '', args.join(' '));
  }
  for (const args of [['--v2', '--check'], ['--check', '--v2']]) {
    const r = run(...args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.stderr, 'REFUSING: --v2 is retired; the build has no switch that chooses the SDK files (build.js\'s header lists its flags)\n');
    assert.equal(r.stdout, '', args.join(' '));
  }
  for (const [flag, value] of [['--prior', sdk], ['--prior-deps', sdk], ['--prior-adapter-private-copy', 'hostCapabilities']]) {
    for (const args of [[flag, value, '--check'], ['--check', flag, value], ['--out', makeTempDir('vendor-check-flags-out-'), flag, value]]) {
      const r = run(...args);
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
      assert.equal(r.stderr, `REFUSING: ${flag} is retired; a shipped build is read from its commit and held to its pins in shipped-builds.json; nothing of it is rebuilt\n`);
      assert.equal(r.stdout, '', args.join(' '));
    }
  }
  // Another unknown flag is not read, as before the switch was retired: the build answers as it does without it.
  for (const flag of ['--chek', '--prior-dep']) {
    const r = run(flag, '--out', makeTempDir('vendor-check-flags-out-'));
    assert.equal(r.status, 2, `${flag}: ${r.stderr}`);
    assert.match(r.stderr, noEntry, flag);
    assert.equal(r.stdout, '', flag);
  }
  assert.deepEqual(fs.readdirSync(sdk), [], 'nothing is written');
  // With --commit the code-table paths are paths in the checkout, read from the commit: one outside it is refused.
  const { root, first } = monorepo();
  const outside = node([path.join(BUILD_DIR, 'build.js'), '--sdk', root, '--from-src', '--commit', first, '--out', makeTempDir('vendor-check-flags-out-'), '--codes-table', path.join(sdk, 'table.ts')]);
  assert.equal(outside.status, 2, outside.stderr);
  assert.match(outside.stderr, /with --commit, .*table\.ts must be a path in the checkout/);
  // A relative path that climbs out through `..` is outside too, however it starts.
  const climbs = node([path.join(BUILD_DIR, 'build.js'), '--sdk', root, '--from-src', '--commit', first, '--out', makeTempDir('vendor-check-flags-out-'), '--codes-table', 'packages/../../outside.ts']);
  assert.equal(climbs.status, 2, climbs.stderr);
  assert.match(climbs.stderr, /with --commit, packages\/\.\.\/\.\.\/outside\.ts must be a path in the checkout/);
});

// An empty folder inside a repository with a commit, as the temporary folder is when it lies in a Git worktree.
function insideARepository(prefix) {
  const repository = makeTempDir(prefix);
  git(repository, 'init', '-q');
  git(repository, '-c', 'user.email=maker@contoso.com', '-c', 'user.name=maker', 'commit', '-q', '--allow-empty', '-m', 'one');
  const folder = path.join(repository, 'sdk');
  fs.mkdirSync(folder);
  return folder;
}
// The environment of a child that is to find no repository for `folder`: without it Git looks up through the parents and `--commit HEAD` reads
// the HEAD of the one around it. The ceiling stops it at `folder`. It is the real path, because Git compares it with the real path of the
// folder it runs in.
// https://git-scm.com/docs/git#Documentation/git.txt-GITCEILINGDIRECTORIES
function inNoRepository(folder) {
  return { GIT_CEILING_DIRECTORIES: path.dirname(fs.realpathSync.native(folder)) };
}

// A check compares the build with the committed files; one written over them first would compare the candidate with itself, so a
// drifted bundle would read "identical". The committed folders are refused by identity, not by spelling: a path that climbs back
// into them, or a link (a junction on Windows, which needs no privilege) that points at them, is the same folder.
test('build.js --check refuses an --out folder that is the committed vendor folder or the code table\'s, under any alias', (t) => {
  const sdk = makeTempDir('vendor-check-out-');
  const vendor = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
  const codes = path.dirname(require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js').CODES_TABLE);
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
  const { outRefusal, publishOut } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/out-folder.js');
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
  const { REFERENCE_DIRS } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/out-folder.js');
  const plugins = path.join(REPO_ROOT, 'plugins');
  const expected = [
    path.join(plugins, 'model-apps', 'scripts', 'vendor'),
    path.dirname(require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js').CODES_TABLE),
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
  const ts = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js').loadVendoredTypeScript();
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
