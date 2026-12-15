'use strict'; // @test area=genpage layer=unit kind=behaviour
// The page commands (engine/features/pages/page-commands.js) run in a bare V8 context — no `process`, `Buffer`, `require` of a Node
// built-in — over an in-memory page backend and folder and answer there, and write there, exactly what the same module loaded by Node
// answers and writes: every command, its refusals, a download over files it replaces (BOM, CRLF, non-ASCII, a lone surrogate) and one
// that reads a page it cannot, and what a failure prints. A mutant that reaches a Node global fails. The command's own bytes are pinned by
// the entry goldens (golden/effect-order-entries.json, golden/page-write-faults-genpage.json).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadBare } = require('./helpers/bare-vm.js');
const nodeRealm = require('../../../../../plugins/model-apps/engine/features/pages/page-commands.js');

const RULE = 'features/pages/page-commands.js';
const PAGE = '11111111-2222-3333-4444-555555555555';
const OTHER = '66666666-7777-8888-9999-000000000000';
const APP = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SOURCE = '\uFEFFexport default () => "é ✓";\r\n';

// The page backend and the folder, in memory; every call is logged so the two realms' effects are compared.
function world({ disk: given = {}, unreadable = [], notInEnv = false } = {}) {
  const log = [];
  const disk = new Map(Object.entries(given));
  const pages = [{ pageId: PAGE, name: 'Over\\"view' }, { pageId: OTHER, name: 'alpha' }];
  const note = (name) => (...args) => { log.push([name, ...args]); };
  const environment = {
    enumerateEnv: async () => { note('enumerateEnv')(); return notInEnv ? { ok: false, code: 'X_LIST', error: 'list failed' } : { ok: true, pages }; },
    enumeratePages: async (appId, options) => { note('enumeratePages')(appId, options); return { ok: true, pages: [{ pageId: PAGE, name: 'Shown' }, { pageId: 'f'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), name: '' }] }; },
    read: async (id) => {
      note('read')(id);
      if (unreadable.includes(id)) throw Object.assign(new Error(`page ${id} is not there`), { code: 'GENPAGE_NOT_FOUND' });
      return { id, name: 'Over\\"view', source: SOURCE };
    },
    runtimeTypes: async (dataSources, options) => { note('runtimeTypes')(dataSources, options); return 'declare const x: "\uD800";\n'; },
    describe: async (id) => { note('describe')(id); return { name: 'Over\\"view', dataSources: id === PAGE ? ['account'] : null }; },
    baseLanguage: async () => { note('baseLanguage')(); return 1033; },
    placeInApp: async (appId, plan) => { note('placeInApp')(appId, plan); return { added: [PAGE], alreadyPlaced: [], appEdited: true, pinnedViews: [], warnings: ['w'] }; },
    removeFromApp: async (appId, id, options) => { note('removeFromApp')(appId, id, options); return { removed: true, warnings: [] }; },
    delete: async (id, options) => {
      note('delete')(id, options);
      if (!options.allowDestructive) throw Object.assign(new Error('refused'), { code: 'GENPAGE_DELETE_REFUSED', pageId: id, fileRows: 3, apps: [APP] });
      return { pageId: id, name: 'Over\\"view', fileRows: 3, conversationMessages: 2, historyRemoved: true, verified: true };
    },
    compilerRefresh: async (input) => { note('compilerRefresh')(input); return { action: 'refresh', pageId: input.pageId, proposedSource: input.localSource + '// next\n' }; },
  };
  const files = {
    resolve: (p) => (p.startsWith('/') ? p : `/w/${p}`),
    dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '/',
    join: (folder, name) => `${folder}/${name}`,
    isThere: (p) => { log.push(['isThere', p]); return disk.has(p); },
    outputFolder: (p, options) => {
      log.push(['outputFolder', p, options]);
      if (disk.get(p) === 'link') throw Object.assign(new Error(`${p} is a link`), { code: 'UNSAFE_OUTPUT' });
      if (options && options.create) disk.set(p, 'dir');
      return p;
    },
    plainFileTarget: (p) => { log.push(['plainFileTarget', p]); if (disk.get(p) === 'link') throw Object.assign(new Error(`${p} is a link`), { code: 'UNSAFE_OUTPUT' }); },
    sameFile: (a, b) => a.toLowerCase() === b.toLowerCase(),
    // Bytes of this realm's own making: the rule compares them as a Uint8Array, never as a Buffer.
    readBytes: (p) => { log.push(['readBytes', p]); return disk.has(p) ? Uint8Array.from(Buffer.from(disk.get(p), 'utf8')) : null; },
    readText: (p) => { log.push(['readText', p]); if (!disk.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return disk.get(p); },
    writeText: (p, text) => { log.push(['writeText', p, text]); disk.set(p, text); return p; },
    removeFile: (p) => { log.push(['removeFile', p]); return disk.delete(p); },
  };
  return { ports: { environment, files }, log, disk };
}

const CASES = [
  ['list the environment', 'list', {}],
  ['list an app', 'list', { appId: APP, includeUnpublished: true }],
  ['list fails', 'list', {}, { notInEnv: true }],
  ['download over replaced files', 'download', { pageIds: [PAGE, OTHER], outputDirectory: '/out' },
    { disk: { [`/out/${PAGE}/page.tsx`]: 'old', [`/out/${OTHER}/page.tsx`]: SOURCE, [`/out/${OTHER}/prompt.txt`]: 'stale' } }],
  ['download a page outside the app', 'download', { pageIds: [OTHER], outputDirectory: '/out', appId: APP }],
  ['download a page it cannot read', 'download', { pageIds: [PAGE, OTHER], outputDirectory: '/out' }, { unreadable: [OTHER] }],
  ['download into a link', 'download', { pageIds: [PAGE], outputDirectory: '/out' }, { disk: { [`/out/${PAGE}/page.tsx`]: 'link' } }],
  ['types', 'types', { dataSources: ['account'], outputFile: 'types.d.ts', detail: 'colors', detailLevel: 'ColorsDefaultsConstraints' }],
  ['types into a link', 'types', { dataSources: [], outputFile: 'types.d.ts', detail: 'none', detailLevel: 'None' }, { disk: { '/w/types.d.ts': 'link' } }],
  ['add to app', 'add-to-app', { appId: APP, pageId: PAGE }],
  ['add a raw page as a draft with a title', 'add-to-app', { appId: APP, pageId: OTHER, title: 'Mine', publish: false }],
  ['remove from app', 'remove-from-app', { appId: APP, pageId: PAGE, allowEmpty: false }],
  ['delete refused', 'delete', { pageId: PAGE, allowDestructive: false }],
  ['delete', 'delete', { pageId: PAGE, allowDestructive: true }],
  ['refresh', 'prepare-compiler-refresh', { pageId: PAGE, file: 'page.tsx', outputFile: 'next.tsx' }, { disk: { '/w/page.tsx': SOURCE } }],
  ['refresh over the source', 'prepare-compiler-refresh', { pageId: PAGE, file: 'page.tsx', outputFile: 'PAGE.tsx' }, { disk: { '/w/page.tsx': SOURCE } }],
  ['refresh an unreadable source', 'prepare-compiler-refresh', { pageId: PAGE, file: 'gone.tsx' }],
];

async function run(rule, [, verb, args, given]) {
  const { ports, log, disk } = world(given);
  let answer;
  try { answer = await rule.runPageCommand(verb, args, ports); } catch (e) { answer = { threw: rule.failureOf(e) }; }
  return JSON.parse(JSON.stringify({ answer, log, disk: [...disk] }));
}

test('every page command answers, writes and fails the same in a bare V8 context', async () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const c of CASES) assert.deepStrictEqual(await run(rule, c), await run(nodeRealm, c), c[0]);
  const outcome = async (name) => (await run(nodeRealm, CASES.find((c) => c[0] === name))).answer;
  // The answers the scenarios exist for, so the comparison above is not of two empty runs.
  assert.deepStrictEqual((await outcome('list the environment')).pages.map((p) => p.name), ['alpha', 'Over"view']);
  const download = await outcome('download over replaced files');
  assert.deepStrictEqual(download.pages.map((p) => [p.replaced, p.removed]), [[['page.tsx'], undefined], [undefined, ['prompt.txt']]]);
  assert.equal((await outcome('download a page it cannot read')).threw.code, 'GENPAGE_NOT_FOUND');
  assert.equal((await outcome('types')).bytes, Buffer.byteLength('declare const x: "\uD800";\n', 'utf8'));
  assert.deepStrictEqual((await outcome('delete refused')).threw, { ok: false, error: 'refused', code: 'GENPAGE_DELETE_REFUSED', pageId: PAGE, apps: [APP], fileRows: 3 });
  assert.equal((await outcome('refresh over the source')).threw.code, 'UNSAFE_OUTPUT');
  assert.equal((await outcome('refresh an unreadable source')).threw.code, 'COMPILER_REFRESH_SOURCE_UNREADABLE');
  // Every page is read before a file is written.
  const unread = await run(nodeRealm, CASES.find((c) => c[0] === 'download a page it cannot read'));
  assert.ok(!unread.log.some(([kind]) => kind === 'writeText' || kind === 'outputFolder'));
});

test('a page command takes exactly its own ports before its first effect', async () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  const { ports, log } = world();
  const { compilerRefresh, ...environment } = ports.environment;
  await assert.rejects(rule.runPageCommand('prepare-compiler-refresh', { pageId: PAGE, file: 'page.tsx' }, { environment, files: ports.files }),
    /prepare-compiler-refresh: the host must supply environment\.compilerRefresh/);
  assert.deepStrictEqual(log, []);
  // list needs no files port at all.
  const listed = await rule.runPageCommand('list', {}, { environment: ports.environment });
  assert.equal(listed.count, 2);
});

test('a page command that reaches a Node global fails the proof', async () => {
  const { exports: { rule } } = loadBare({ rule: RULE }, {
    transform: (abs, source) => (abs.endsWith(path.join('pages', 'page-commands.js'))
      ? source.replace('const target = files.resolve(outputFile);', "const target = require('node:path').resolve(outputFile);")
      : source),
  });
  await assert.rejects(run(rule, CASES.find((c) => c[0] === 'types')).then((r) => { throw new Error(JSON.stringify(r.answer)); }), /require\('node:path'\) is not available/);
});
