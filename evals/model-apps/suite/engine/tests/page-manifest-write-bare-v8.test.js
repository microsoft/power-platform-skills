'use strict'; // @test area=genpage layer=unit kind=behaviour
// The page-manifest writer (engine/features/pages/page-manifest-write.js) runs in a bare V8 context — no `process`, `Buffer`, `require`
// of a Node built-in — over an in-memory folder and answers there, and writes there, exactly what the same module loaded by Node answers
// and writes over the same folder: the working-folder refusals, a fresh folder, a rerun that keeps the author's files (with a BOM, with
// version drift), each refusal of an existing package.json, and each confinement refusal of a write. A mutant that reaches a Node global
// fails. The command's own bytes are pinned by the entry goldens (golden/cli-generate-page-manifest.json, golden/effect-order-entries.json).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadBare } = require('./helpers/bare-vm.js');
const nodeRealm = require('../../../../../plugins/model-apps/engine/features/pages/page-manifest-write.js');
const { buildPackageJson } = require('../../../../../plugins/model-apps/engine/features/pages/workspace-manifest.js');

const RULE = 'features/pages/page-manifest-write.js';

// A POSIX-shaped memory folder. An entry is [kind, { nlink, mode, target, text }]; `realpaths` maps a path to where it resolves, and
// `throws` maps a path to the code its probe throws with.
function memoryFiles({ entries = {}, realpaths = {}, throws = {}, replaceFails } = {}) {
  const log = [];
  const disk = new Map(Object.entries(entries));
  const fail = (p) => { if (throws[p]) throw Object.assign(new Error(`${throws[p]}: ${p}`), { code: throws[p] }); };
  const statOf = ([kind, { nlink = 1, mode = 0o644 } = {}]) => ({
    isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link', nlink, mode,
  });
  const files = {
    join: (folder, name) => `${folder}/${name}`,
    parentOf: (p) => p.slice(0, p.lastIndexOf('/')) || '/',
    baseName: (p) => p.slice(p.lastIndexOf('/') + 1),
    relative: (from, to) => (to === from ? '' : to.startsWith(`${from}/`) ? to.slice(from.length + 1) : `../${to}`),
    isAbsolute: (p) => p.startsWith('/'),
    exists: (p) => disk.has(p),
    lstat: (p) => { fail(p); if (!disk.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return statOf(disk.get(p)); },
    stat: (p) => {
      fail(p);
      const e = disk.get(p);
      if (!e) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      return statOf(e[0] === 'link' ? disk.get(e[1].target) : e);
    },
    realpath: (p) => { fail(p); if (!disk.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return realpaths[p] || p; },
    readText: (p) => { log.push(['readText', p]); return disk.get(p)[1].text; },
    replace: (folder, p, dest, text, entry) => {
      log.push(['replace', folder, p, text.length, entry ? entry.mode & 0o777 : null]);
      if (replaceFails) throw Object.assign(new Error(`failed to write ${p}: EXDEV`), { code: 'IO_ERROR' });
      // The file lands at the destination the writer checked, which is the name of `p` in that folder.
      assert.equal(dest, `${folder}/${p.slice(p.lastIndexOf('/') + 1)}`);
      disk.set(dest, ['file', { text }]);
    },
  };
  return { files, log };
}

const pkg = buildPackageJson('account-gallery', ['charts']);
const pkgText = (deps = pkg.dependencies) => JSON.stringify({ ...pkg, dependencies: deps }, null, 2);
const W = { '/w': ['dir'] };
const drifted = Object.fromEntries(Object.keys(pkg.dependencies).map((k, i) => [k, i ? pkg.dependencies[k] : '0.0.1']));
const [, firstDep] = Object.keys(pkg.dependencies);

const FOLDERS = [
  ['missing', {}],
  ['a link', { entries: { '/w': ['link', { target: '/real' }], '/real': ['dir'] } }],
  ['a file', { entries: { '/w': ['file'] } }],
  ['unreadable', { entries: W, throws: { '/w': 'EACCES' } }],
  ['a folder', { entries: W, realpaths: { '/w': '/real/w' } }],
];

const input = (extra = {}) => ({ workingDir: '/w', slug: 'account-gallery', features: ['charts'], force: false, approvedRoot: '/w', ...extra });
const WRITES = [
  ['a fresh folder', input(), { entries: W }],
  ['a rerun keeps both files', input(), { entries: { ...W, '/w/package.json': ['file', { text: pkgText() }], '/w/genpage.d.ts': ['file'] } }],
  ['a rerun over a BOM', input(), { entries: { ...W, '/w/package.json': ['file', { text: `\uFEFF${pkgText()}` }] } }],
  ['a rerun with version drift', input(), { entries: { ...W, '/w/package.json': ['file', { text: pkgText(drifted) }] } }],
  ['a package missing', input(), { entries: { ...W, '/w/package.json': ['file', { text: pkgText({ [firstDep]: pkg.dependencies[firstDep] }) }] } }],
  ['unparsable', input(), { entries: { ...W, '/w/package.json': ['file', { text: '{ nope' }] } }],
  ['package.json a folder', input(), { entries: { ...W, '/w/package.json': ['dir'] } }],
  ['package.json unreadable', input(), { entries: W, throws: { '/w/package.json': 'EACCES' } }],
  ['--force keeps the mode', input({ force: true }), { entries: { ...W, '/w/package.json': ['file', { text: '{}', mode: 0o100640 }] } }],
  ['--force over a link', input({ force: true }), { entries: { ...W, '/w/package.json': ['link', { target: '/outside' }] } }],
  ['--force over a hard link', input({ force: true }), { entries: { ...W, '/w/package.json': ['file', { nlink: 2 }] } }],
  ['--force over read-only', input({ force: true }), { entries: { ...W, '/w/package.json': ['file', { mode: 0o100444 }] } }],
  ['the folder swapped for a link', input(), { entries: W, realpaths: { '/w': '/elsewhere' } }],
  ['the folder gone', input(), { entries: {} }],
  ['the folder a file now', input(), { entries: { '/w': ['file'] } }],
  ['the folder uninspectable', input(), { entries: W, throws: { '/w': 'EIO' } }],
  ['the replace fails', input(), { entries: W, replaceFails: true }],
  ['no approved root', input({ approvedRoot: '' }), { entries: W }],
];

const clean = (value) => JSON.parse(JSON.stringify(value));
const outcome = (fn) => { try { return clean({ answer: fn() }); } catch (e) { return { threw: e.message, code: e.code }; } };
// Each refusal is also said through the report, once, with the line it answers.
const folderRun = (rule, [, given]) => {
  const said = [];
  const answer = outcome(() => rule.approveWorkingFolder('/w', { files: memoryFiles(given).files, report: { refuse: (line) => said.push(line) } }));
  if (answer.answer) assert.deepStrictEqual(said, answer.answer.refused ? [answer.answer.refused] : []);
  return answer;
};
const writeRun = (rule, [, given, at]) => {
  const { files, log } = memoryFiles(at);
  return { ...outcome(() => rule.writePageManifest(given, { files })), log: clean(log) };
};

test('the manifest writer in a bare V8 context answers and writes what it answers and writes in Node, over the same memory folder', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const s of FOLDERS) assert.deepStrictEqual(folderRun(rule, s), folderRun(nodeRealm, s), s[0]);
  for (const s of WRITES) assert.deepStrictEqual(writeRun(rule, s), writeRun(nodeRealm, s), s[0]);

  assert.deepStrictEqual(FOLDERS.map((s) => folderRun(nodeRealm, s)), [
    { answer: { refused: 'working directory does not exist: /w' } },
    { answer: { refused: 'refusing to use /w as the working directory: it is a symbolic link or junction. Pass the directory it points to if that is intended.' } },
    { answer: { refused: 'not a directory: /w' } },
    { answer: { refused: 'failed to stat working directory: EACCES: /w' } },
    { answer: { approvedRoot: '/real/w' } },
  ]);
  const by = Object.fromEntries(WRITES.map((s) => [s[0], writeRun(nodeRealm, s)]));
  assert.deepStrictEqual(by['a fresh folder'].answer, { pkgResult: { wrote: true }, dtsResult: { wrote: true } });
  assert.deepStrictEqual(by['a fresh folder'].log.map(([kind, , p]) => [kind, p]), [['replace', '/w/package.json'], ['replace', '/w/genpage.d.ts']]);
  const kept = { wrote: false, reason: 'exists (use --force to overwrite)' };
  assert.deepStrictEqual(by['a rerun keeps both files'].answer, { pkgResult: kept, dtsResult: kept });
  assert.deepStrictEqual(by['a rerun over a BOM'].answer.pkgResult, kept);
  assert.ok(by['a rerun with version drift'].answer.pkgResult.versionDrift.length);
  assert.deepStrictEqual(by['--force keeps the mode'].log.at(0), ['replace', '/w', '/w/package.json', JSON.stringify(pkg, null, 2).length + 1, 0o640]);
  const codes = Object.fromEntries(WRITES.filter((s) => by[s[0]].code).map((s) => [s[0], by[s[0]].code]));
  assert.deepStrictEqual(codes, {
    'a package missing': 'STALE_MANIFEST',
    unparsable: 'STALE_MANIFEST',
    'package.json a folder': 'STALE_MANIFEST',
    'package.json unreadable': 'STALE_MANIFEST',
    '--force over a link': 'UNSAFE_OUTPUT',
    '--force over a hard link': 'UNSAFE_OUTPUT',
    '--force over read-only': 'IO_ERROR',
    'the folder swapped for a link': 'UNSAFE_OUTPUT',
    'the folder gone': 'UNSAFE_OUTPUT',
    'the folder a file now': 'UNSAFE_OUTPUT',
    'the folder uninspectable': 'UNSAFE_OUTPUT',
    'the replace fails': 'IO_ERROR',
    'no approved root': 'UNSAFE_OUTPUT',
  });
  // Every refusal of package.json is answered before anything is written.
  for (const name of Object.keys(codes).filter((n) => n !== 'the replace fails')) assert.ok(!by[name].log.some(([kind]) => kind === 'replace'), name);
});

test('the two retained checks answer the same in a bare V8 context', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  const at = { entries: { ...W, '/w/package.json': ['file', { text: pkgText(drifted) }] } };
  const ask = (r) => outcome(() => r.validateExistingPackageJson('/w/package.json', pkg, { files: memoryFiles(at).files }));
  assert.deepStrictEqual(ask(rule), ask(nodeRealm));
  const write = (r) => outcome(() => r.writeIfAllowed('/w/package.json', '{}', true, '/w', { files: memoryFiles(at).files }));
  assert.deepStrictEqual(write(rule), write(nodeRealm));
  assert.deepStrictEqual(write(nodeRealm), { answer: { wrote: true } });
});

test('a manifest writer that reaches a Node global fails the proof', () => {
  const { exports: { rule } } = loadBare({ rule: RULE }, {
    transform: (abs, source) => (abs.endsWith(path.join('pages', 'page-manifest-write.js')) ? source.replace('const dir = files.parentOf(filePath);', "const dir = require('node:path').dirname(filePath);") : source),
  });
  assert.match(writeRun(rule, WRITES[0]).threw, /require\('node:path'\) is not available/);
});
