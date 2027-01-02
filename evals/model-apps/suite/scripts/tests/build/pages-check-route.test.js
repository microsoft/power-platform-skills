'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The command line's own pages phase lets the text of a page go once it is proved that the page reader would read it without the
// parser (engine/build/writer/pages-create.js streamedPageNeedingParser); the parser itself - the vendored TypeScript compiler - is
// still loaded where it was: after every page source has been read once, when the first page that needs it is asked. Each case runs
// the real command line (`cold`, the three-page app of helpers/memory-budget.js) in a fresh process, with
// helpers/page-check-recorder.js preloaded to record the page reads, the navigation oracle's calls and the compiler's first load, and
// checks, independently of the trace, that the command line's private probe ran (so the streaming route was taken). Page0 needs the
// parser either for its own text, or only for its text resolved (the 36-character stand-in id in place of `PAGEREF_page1`, which
// moves the lexer's look-ahead onto a regular expression). Asking the reader about a page once the compiler is loaded is not part of
// the trace compared: every other caller's check asks each later page again, the streaming route has already let those pages go. A programmatic build -
// scripts/host/sdk-build.js runSdkBuild, the plugin's own ports (nodeWriterPorts) and a caller's options - takes that check whole.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { measure } = require('../helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook, not the hook of one of the cases below.
require('../helpers/temp-dirs.js');

const RECORDER = path.join(SORTED_TESTS_DIR, 'helpers', 'page-check-recorder.js');
const PAGE = "import * as React from 'react';\nexport default function KitchenPage() { return <div>Kitchen</div>; }\n";
const DEMAND = {
  // A generic call signature: the lexer cannot tell `<U>` from an element.
  original: { text: 'interface Api { <U>(x: U): U; }\n', asks: ['extract', 'real', 'Page0'] },
  resolved: {
    text: `if (Xrm.Navigation.navigateTo({pageType:"generative",pageId:"PAGEREF_page1"})${' '.repeat(1920)}) /abc/.test("x");\n`,
    asks: ['resolve', 'real', 'Page0'],
    navigatesTo: [{ targetKey: 'page1' }],
  },
};
// The reads and the compiler load of every other caller's check, for both cases: every page source once, the compiler, then the build's own reads.
const BASE_TRACE = [
  'read Page0.tsx', 'read Page1.tsx', 'read Page2.tsx', 'compiler',
  'read Page0.tsx', 'read Page1.tsx', 'read Page2.tsx', 'read Page0.tsx', 'read Page1.tsx', 'read Page2.tsx',
];

for (const [kind, demand] of Object.entries(DEMAND)) {
  test(`the command line loads the parser after every first read when Page0 needs it for its ${kind} text`, { timeout: 240000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-check-route-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    const record = path.join(dir, 'record.json');
    const preload = path.join(dir, 'preload.js');
    fs.writeFileSync(preload, `require(${JSON.stringify(RECORDER)})(process.env.PAGE_CHECK_RECORD);\n`);
    const result = await measure({
      command: 'cold', input: 'pages3', traceGc: false, nodeFlags: ['--require', preload], env: { PAGE_CHECK_RECORD: record },
      prepare: (run) => {
        const app = path.join(run, 'app');
        const specFile = path.join(app, 'app-spec.json');
        const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
        for (let i = 0; i < 3; i += 1) fs.writeFileSync(path.join(app, `Page${i}.tsx`), `/* Page${i} */\n${i === 0 ? demand.text : ''}${PAGE}`);
        if (demand.navigatesTo) spec.pages[0].navigatesTo = demand.navigatesTo;
        fs.writeFileSync(specFile, JSON.stringify(spec));
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const events = JSON.parse(fs.readFileSync(record, 'utf8'));
    assert.ok(events.some((event) => event[1] === 'probe'), 'the command line took its streaming route (its private probe asked about a page)');
    assert.deepEqual(events.filter(([what]) => what === 'read' || what === 'compiler').map((event) => event.join(' ')), BASE_TRACE);
    const at = events.findIndex(([what]) => what === 'compiler');
    assert.deepEqual(events[at - 1], demand.asks, 'the compiler is loaded when Page0 is asked with the build\'s own reader');
  });
}

test('a programmatic build over the plugin\'s own ports checks its pages as before: every source read, then each page asked', { timeout: 120000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-check-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const appDir = path.join(dir, 'app');
  fs.mkdirSync(appDir);
  for (let i = 0; i < 3; i += 1) fs.writeFileSync(path.join(appDir, `Page${i}.tsx`), `/* Page${i} */\n${i === 0 ? DEMAND.original.text : ''}${PAGE}`);
  const record = path.join(dir, 'record.json');
  const preload = path.join(dir, 'preload.js');
  fs.writeFileSync(preload, `require(${JSON.stringify(RECORDER)})(${JSON.stringify(record)});\n`);
  // The pages phase alone, on an app the fake service already has; its page listing is not served, so the build halts there.
  const caller = `
    const { runSdkBuild } = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'scripts', 'host', 'sdk-build.js'))});
    const { fakeGenpage } = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'fake-genpage.js'))});
    const spec = { schemaVersion: 2, solution: { uniqueName: 'ContosoPages', publisherPrefix: 'contoso' }, app: { name: 'Contoso Pages', uniqueName: 'contoso_pages' },
      pages: [0, 1, 2].map((i) => ({ key: 'page' + i, name: 'Page' + i, source: { kind: 'tsx', codeFile: 'Page' + i + '.tsx' } })),
      appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ page: 'page0' }] }] }] } };
    const rows = { appmodule: [{ appmoduleid: '00000000-0000-4000-8000-000000000001', appmoduleidunique: '00000000-0000-4000-8000-000000000002', uniquename: 'contoso_pages' }], appmodulecomponent: [{ objectid: '00000000-0000-4000-8000-000000000003', componenttype: 62 }], sitemap: [{ sitemapxml: '<SiteMap />' }] };
    const sdk = { queryRecords: async (entity) => rows[entity] || [], createWebResource: async () => ({ id: 'manifest-id' }), addSolutionComponent: async () => {} };
    runSdkBuild(spec, { sdk, provisionSdk: sdk, apply: true, appDir: ${JSON.stringify(appDir)}, phases: ['pages'], changedOnly: { resolvedAppId: '00000000-0000-4000-8000-000000000001', selectedKeys: ['page0', 'page1', 'page2'], skipSitemapFinalize: true }, genpage: fakeGenpage() })
      .then(() => console.log('built'), (error) => console.log('halted ' + (error.code || error.message)));
  `;
  const run = spawnSync(process.execPath, ['--require', preload, '-e', caller], { encoding: 'utf8', timeout: 100000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'halted sdk-error');
  const page = (what, i) => (what === 'read' ? ['read', `Page${i}.tsx`] : [what, 'real', `Page${i}`]);
  assert.deepEqual(JSON.parse(fs.readFileSync(record, 'utf8')), [
    page('read', 0), page('read', 1), page('read', 2), page('extract', 0), ['compiler'], page('extract', 1), page('extract', 2),
    page('read', 0), page('extract', 0), page('read', 1), page('extract', 1), page('read', 2), page('extract', 2),
  ]);
});

// A build handed separately to the exported runBuildCommand of the running command line - build-model-app.js is the process's main
// module - checks its pages as every programmatic build does: only main() hands the command line's token to the invocation it makes, and
// the exported functions always take the ambient captures. The preload stops the command line's own apply where it would start
// (engine/build/apply-run.js runApplyCommand, at its first call) and keeps what it was handed; once main() has reported that stop, the
// preload hands the same input, under a build lease of its own as main() takes one, to the main module's exported runBuildCommand.
const SEPARATE = (recorder) => `require(${JSON.stringify(recorder)})(process.env.PAGE_CHECK_RECORD);
const Module = require('node:module');
const path = require('node:path');
let captured = null;
let started = false;
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  const exported = realLoad.apply(this, arguments);
  let resolved;
  try { resolved = Module._resolveFilename(request, parent, isMain); } catch { return exported; }
  if (resolved.split(path.sep).join('/').endsWith('/engine/build/apply-run.js') && !exported.separatelyWrapped) {
    const own = exported.runApplyCommand;
    exported.separatelyWrapped = true;
    exported.runApplyCommand = function runApplyCommand(input) {
      if (captured === null) { captured = input; throw new Error('the command line\\'s own apply stops here'); }
      return own.apply(this, arguments);
    };
  }
  return exported;
};
const exit = process.exit;
process.exit = function separateExit(code) {
  if (captured === null || started) return exit.call(process, code);
  started = true;
  // A preloaded module's own require.main was read before the command line loaded; process.mainModule is the command line's module.
  const main = process.mainModule;
  const scripts = path.dirname(main.filename);
  const { withAppBuildLease } = require(path.join(scripts, 'host', 'app-operation-lease.js'));
  const { appUniqueName } = require(path.join(scripts, 'host', 'sdk-build.js'));
  const { opts, ...command } = captured;
  withAppBuildLease({ workspaceDir: command.workspaceDir, appUniqueName: appUniqueName(command.spec), warn: () => {} },
    (buildLease) => main.exports.runBuildCommand({ ...command, opts: { ...opts, buildLease } }))
    .then((out) => { process.stdout.write('separate ' + out.ok + '\\n'); exit.call(process, out.ok ? 0 : 1); },
      (error) => { process.stderr.write('separate threw ' + (error && error.stack) + '\\n'); exit.call(process, 3); });
};
`;

test('a build handed separately to the running command line\'s exported runBuildCommand checks its pages as every other caller does', { timeout: 240000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-check-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const record = path.join(dir, 'record.json');
  const preload = path.join(dir, 'preload.js');
  fs.writeFileSync(preload, SEPARATE(RECORDER));
  const result = await measure({
    command: 'cold', input: 'pages3', traceGc: false, nodeFlags: ['--require', preload], env: { PAGE_CHECK_RECORD: record },
    prepare: (run) => {
      for (let i = 0; i < 3; i += 1) fs.writeFileSync(path.join(run, 'app', `Page${i}.tsx`), `/* Page${i} */\n${i === 0 ? DEMAND.original.text : ''}${PAGE}`);
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^separate true$/m, 'the separately handed build ran, and succeeded');
  const events = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.deepEqual(events.filter((event) => event[1] === 'probe'), [], 'no page was asked of the command line\'s private probe');
  assert.deepEqual(events.filter(([what]) => what === 'read' || what === 'compiler').map((event) => event.join(' ')), BASE_TRACE);
  const page = (what, i) => (what === 'read' ? ['read', `Page${i}.tsx`] : [what, 'real', `Page${i}`]);
  assert.deepEqual(events.slice(0, 7), [page('read', 0), page('read', 1), page('read', 2), page('extract', 0), ['compiler'], page('extract', 1), page('extract', 2)]);
});

// The engine entry every caller makes (scripts/host/sdk-build.js createEngineEntry) keeps the shape it had: it takes no argument, and
// whatever it is handed it ignores, without loading the command line's token module (host/command-line-build.js).
test('createEngineEntry takes no argument and, handed one, ignores it without loading the command line\'s token module', () => {
  const sdkBuild = path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'scripts', 'host', 'sdk-build.js');
  const caller = `
    const path = require('node:path');
    const tokenModule = () => Object.keys(require.cache).filter((file) => file.endsWith(path.join('host', 'command-line-build.js'))).length;
    const { createEngineEntry } = require(${JSON.stringify(sdkBuild)});
    const shape = (entry) => Object.keys(entry).sort().join(',');
    const bare = shape(createEngineEntry());
    const handed = [{}, Object.freeze(Object.create(null)), 'token', 1, null].map((argument) => shape(createEngineEntry(argument)) === bare);
    console.log(JSON.stringify({ length: createEngineEntry.length, handed, tokenModule: tokenModule() }));
  `;
  const run = spawnSync(process.execPath, ['-e', caller], { encoding: 'utf8', timeout: 100000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { length: 0, handed: [true, true, true, true, true], tokenModule: 0 });
});
