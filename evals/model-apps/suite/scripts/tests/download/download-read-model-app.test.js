'use strict'; // @test area=download layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The download in two parts. readModelApp makes every remote read and all the assembly, and answers the data with the warnings in the order
// they arose. What it needs of the host it is handed: the prior-data readers (`prior`), which it calls where the download always read the
// earlier app-spec.json — the page keys once the app, its sitemap, theme, manifest and pages have been checked, the authored options only in
// the late membership branch; the page parser (`parser`), which it asks for only on a page whose reading the lexer had to guess; and the page
// sink. downloadApp (and runDownload over it) is the host: it checks the output folder, hands in readers over <out>/app-spec.json and the
// vendored compiler's loader, writes or stages the page tree, and prints each warning to stderr as it arises.
//
// What the download did before the split is recorded in fixtures/download-before-split.json: each scenario of helpers/download-trace.js was
// run through runDownload at the commit before it (68a086d9), and its outcome, its trace (the reads of app-spec.json, the remote reads and
// the warnings, in one order) and its stderr lines written down as they came. The split download must give the same.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { pagesApp, swapGenpage, treeBytes } = require('../helpers/page-swap.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { traceDownload, traceRunDownload, readersOver, sayOf, shownIn, SCENARIOS, NOT_JSON, keyedSpec, SWAP_A, SWAP_B } = require('../helpers/download-trace.js');
const { readModelApp, specFileReaders, priorSpecReaders, readPreviousPageKeys, loadPageParser, nodeReadServices } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { runDownload } = require('../helpers/handed-sdk-download.js');
// What the command line hands a read (its `services`), as each call below hands it.
const services = nodeReadServices();
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { takeStaging } = require('../../../../../../plugins/model-apps/engine/ports/staging.js');
const { openStagingPublish } = require('../../../../../../plugins/model-apps/engine/read/staging-publish.js');
const { stagingPageSink } = require('../../../../../../plugins/model-apps/engine/read/page-tree.js');
// The recording stands as it was made. One thing reads differently since: a request a refusal repeats WITHOUT its host (the stand-in service here writes it so; a real one names the address, whose
// query was never printed) loses its query too, unless it holds names of columns alone. The table, the read and its path stay. Recorded: `... metadata read: /systemforms?$select=formid,name&$filter=objecttypecode eq 'contoso_item'); no app.mainForms ...`.
const withoutQuery = (line) => line.replace(/(unexpected fixture metadata read: \/[^?\s]*)\?(?!\$select=[A-Za-z,]+\)\))\$.*?(?=; alternate keys|\)\)\. |\); no app\.)/g, '$1');
const BEFORE = Object.fromEntries(Object.entries(require('../fixtures/download-before-split.json')).map(([name, run]) => [name, { ...run, ...(run.lines && { lines: run.lines.map(withoutQuery) }), ...(run.trace && { trace: run.trace.map((step) => (typeof step === 'string' ? withoutQuery(step) : step)) }) }]));

const COLD = path.join(SORTED_TESTS_DIR, 'helpers', 'read-model-app-cold.js');
// The output folder a caller with no disk names: only what the warnings and refusals say uses it (a word no warning holds otherwise).
const HELD_OUT = 'HELD-OUT-FOLDER';
const linesIn = (warnings, out) => warnings.map((text) => shownIn(text, out));

test('a download reads the earlier app-spec.json, reads remotely and warns in the order it did before the split, line for line', async () => {
  for (const name of Object.keys(SCENARIOS)) {
    assert.deepStrictEqual(await traceRunDownload(runDownload, name, makeTempDir('dl-split-')), BEFORE[name], name);
  }
});

// The trace recorded before the split, with the prior-data readers' calls marked where readModelApp makes them: the page-keys read just before
// the file's first reads, and the options read (whether there is a file, then its text) just before its late ones.
function withReaderCalls(trace) {
  const marked = [];
  let group = 0;
  trace.forEach((entry, i) => {
    if (entry.startsWith('fs.') && !(i > 0 && trace[i - 1].startsWith('fs.'))) {
      group += 1;
      marked.push(group === 1 ? 'prior.pageKeys' : 'prior.exists');
    }
    if (group === 2 && entry === 'fs.readFileSync') marked.push('prior.text');
    marked.push(entry);
  });
  return marked;
}

// The page sink and the earlier spec's readers may answer later (a host's staging session, a snapshot): readModelApp awaits each call.
const later = (readers) => Object.fromEntries(Object.entries(readers).map(([k, v]) => [k, typeof v === 'function' ? async (...a) => v(...a) : v]));

test('readModelApp calls the prior-data readers where the download read the file, and answers the warnings it printed', async () => {
  // The staged download and the failing page write are the host's: readModelApp's default sink holds the pages in memory. Readers that
  // answer later are read where, and as, the ones that answer at once are.
  for (const [how, wrap] of [['now', (readers) => readers], ['later', later]]) for (const name of Object.keys(SCENARIOS).filter((n) => !SCENARIOS[n].stagePages && !SCENARIOS[n].failPageWrite)) {
    const out = makeTempDir('dl-split-read-');
    if (SCENARIOS[name].spec !== undefined) fs.writeFileSync(path.join(out, 'app-spec.json'), SCENARIOS[name].spec);
    let warnings = null;
    const got = await traceDownload(async (app, o, trace) => {
      const result = await readModelApp(app.sdk, { genpage: app.genpage, outDir: o, appId: app.appId, appUnique: app.appUnique }, {
        prior: wrap(readersOver(trace, specFileReaders(path.join(o, 'app-spec.json')))),
        parser: loadPageParser,
        services,
        warn: (text) => trace.push(sayOf(text, o)),
      });
      warnings = linesIn(result.warnings, o);
      return result;
    }, out, SCENARIOS[name]);
    assert.strictEqual(got.outcome, BEFORE[name].outcome, `${name} (${how})`);
    assert.deepStrictEqual(got.trace, withReaderCalls(BEFORE[name].trace), `${name} (${how})`);
    assert.deepStrictEqual(got.lines, [], `${name} (${how}): readModelApp writes nothing to stderr`);
    if (warnings) assert.deepStrictEqual(warnings, BEFORE[name].lines, `${name} (${how})`);
  }
});

test('readModelApp hands each warning to `warn` as it arises: a warning, then a throw', async () => {
  const { sdk, appId, appUnique } = pagesApp([SWAP_A, SWAP_B]);
  const heard = [];
  const pageSink = { prepare() {}, receive() { heard.push('receive'); throw new Error('injected sink failure'); } };
  await assert.rejects(
    readModelApp(sdk, { genpage: swapGenpage(), outDir: HELD_OUT, appId, appUnique }, { prior: priorSpecReaders(NOT_JSON), pageSink, services, warn: (text) => heard.push(text) }),
    /injected sink failure/,
  );
  assert.deepStrictEqual(linesIn(heard, HELD_OUT), [BEFORE['warnings-unstaged'].lines[0], 'receive']);
});

test('a caller with no disk hands in readers over the text it holds; with none, there is no earlier spec', async () => {
  const { sdk, appId, appUnique } = pagesApp([SWAP_A, SWAP_B]);
  const options = { genpage: swapGenpage(), outDir: HELD_OUT, appId, appUnique };
  const over = await readModelApp(sdk, options, { prior: priorSpecReaders(NOT_JSON), parser: loadPageParser, services });
  assert.strictEqual(over.ok, true, JSON.stringify(over));
  assert.deepStrictEqual(linesIn(over.warnings, HELD_OUT), BEFORE['warnings-unstaged'].lines);
  const none = await readModelApp(sdk, { ...options, genpage: swapGenpage() }, { parser: loadPageParser, services });
  assert.deepStrictEqual(linesIn(none.warnings, HELD_OUT), BEFORE['warnings-unstaged'].lines.slice(1));
  // The same refusal the file gives: a key given to both pages decides neither.
  const same = keyedSpec([{ key: 'same', pageId: SWAP_A }, { key: 'same', pageId: SWAP_B }]);
  const refused = await readModelApp(sdk, { ...options, genpage: swapGenpage() }, { prior: priorSpecReaders(same), parser: loadPageParser, services });
  assert.strictEqual(`refused ${refused.code}: ${shownIn(refused.error, HELD_OUT)}`, BEFORE['spec-created-during-enumeration'].outcome);
});

test('without a sink readModelApp answers the settled page files: the reverse-resolved source and the config, byte for byte as a download writes them', async (t) => {
  const NAVIGATES = `export default () => navigateTo({pageType:"generative", pageId:"${SWAP_B}"});\n`;
  const genpage = () => fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: NAVIGATES, dataSources: ['contoso_item'] }, { pageId: SWAP_B, name: 'Beta' }] });
  const app = pagesApp([SWAP_A, SWAP_B]);
  const out = makeTempDir('dl-split-files-');
  t.mock.method(process.stderr, 'write', () => true);
  const written = await runDownload({ ...app, genpage: genpage(), outDir: out });
  assert.strictEqual(written.ok, true, JSON.stringify(written));
  assert.ok(!('pageFiles' in written), 'the host result is the one it always answered');
  const read = await readModelApp(app.sdk, { genpage: genpage(), outDir: out, appId: app.appId, appUnique: app.appUnique }, { parser: loadPageParser, services });
  assert.strictEqual(read.ok, true, JSON.stringify(read));
  const held = {};
  for (const { pageId, files } of read.pageFiles) for (const [name, text] of Object.entries(files)) held[`${pageId}/${name}`] = Buffer.from(text, 'utf8').toString('hex');
  assert.deepStrictEqual(held, treeBytes(path.join(out, 'pages')));
  const alpha = read.pageFiles.find((p) => p.pageId === SWAP_A).files;
  assert.match(alpha['page.tsx'], /pageId:"PAGEREF_[a-z0-9_]+"/, 'the source is the reverse-resolved one');
  assert.deepStrictEqual(JSON.parse(alpha['config.json']).dataSources, ['contoso_item']);
});

test('readers that answer later are read as the ones that answer at once: the same warnings, in the same order', async () => {
  const { sdk, appId, appUnique } = pagesApp([SWAP_A, SWAP_B]);
  const options = { genpage: swapGenpage(), outDir: HELD_OUT, appId, appUnique };
  const now = await readModelApp(sdk, options, { prior: priorSpecReaders(NOT_JSON), parser: loadPageParser, services });
  const after = await readModelApp(sdk, { ...options, genpage: swapGenpage() }, { prior: later(priorSpecReaders(NOT_JSON)), parser: loadPageParser, services });
  assert.strictEqual(after.ok, true, JSON.stringify(after));
  assert.deepStrictEqual(after.warnings, now.warnings);
  assert.deepStrictEqual(after.pageFiles, now.pageFiles);
});

test('a sink and readers that answer at once add no promise turn: what each schedules runs after the next call, as on the command line', async () => {
  // Each seam answers at once and queues a marker, as a host that answers synchronously does (the command line's sink and readers): a
  // turn awaited on a plain answer would run that marker before the call that follows. Pinned against the order the command line had.
  const order = [];
  const at = (name, value) => { order.push(name); queueMicrotask(() => order.push(`${name}-microtask`)); return value; };
  const SOURCE = 'export default () => null;\n';
  const genpage = {
    enumerateEnv: async () => ({ ok: true, pages: [{ pageId: SWAP_A, name: 'Alpha' }] }),
    read: async (id) => { order.push('read'); return { pageId: id, name: 'Alpha', files: { 'page.tsx': SOURCE } }; },
  };
  const pageSink = {
    prepare: () => at('prepare'),
    receive: () => at('receive', { pages: [{ pageId: SWAP_A, name: 'Alpha', codeFile: 'Alpha/page.tsx' }], unreadableConfigs: [], unkeptModels: [], unkeptBindings: [] }),
    source: () => at('source', SOURCE),
    replaceSource: () => at('replace'),
    settle: () => at('settle'),
  };
  const prior = { pageKeys: () => at('prior', { keys: new Map(), conflicts: [] }) };
  const { readAppPages } = require('../../../../../../plugins/model-apps/engine/read/app-pages.js');
  const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');
  const out = await readAppPages({}, { genpage, outDir: HELD_OUT, smPages: [{ pageId: SWAP_A, title: 'Alpha' }], concurrency: 1 },
    { say: () => {}, pageSink, prior, pageViews: createPageViews({ defaultLoader: loadPageParser }) });
  assert.ok(!out.refusal, JSON.stringify(out.refusal));
  assert.deepStrictEqual(order.slice(0, 5), ['prepare', 'prior', 'read', 'prepare-microtask', 'prior-microtask']);
  assert.deepStrictEqual(order.slice(5), ['receive', 'source', 'settle', 'receive-microtask', 'source-microtask', 'settle-microtask']);
});

test('a staging sink stages each page file in the session, reads the tree back from it, and the commit publishes what the spec states', async () => {
  const NAVIGATES = `export default () => navigateTo({pageType:"generative", pageId:"${SWAP_B}"});\n`;
  const genpage = () => fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: NAVIGATES, dataSources: ['contoso_item'] }, { pageId: SWAP_B, name: 'Beta' }] });
  const app = pagesApp([SWAP_A, SWAP_B]);
  const options = { genpage: genpage(), outDir: HELD_OUT, appId: app.appId, appUnique: app.appUnique };
  const held = await readModelApp(app.sdk, options, { parser: loadPageParser, services });
  const host = createMemoryHost({ staging: {} });
  const publisher = await openStagingPublish(takeStaging(host.ports.staging).port);
  const staged = await readModelApp(app.sdk, { ...options, genpage: genpage() }, { parser: loadPageParser, services, pageSink: stagingPageSink(publisher, services.parseUrl) });
  assert.strictEqual(staged.ok, true, JSON.stringify(staged));
  assert.ok(!('pageFiles' in staged), 'the tree is the session\'s, not the result\'s');
  assert.deepStrictEqual(staged.spec, held.spec, 'the spec states what was read back from the session');
  assert.deepStrictEqual(staged.warnings, held.warnings);
  assert.deepStrictEqual(host.stagingState().tree, {}, 'nothing is published before the commit');
  await publisher.write('app-spec.json', new TextEncoder().encode(JSON.stringify(staged.spec)));
  assert.deepStrictEqual(await publisher.publish(), { state: 'published', baseline: 'written' });
  const expected = {};
  for (const { pageId, files } of held.pageFiles) for (const [name, text] of Object.entries(files)) expected[`pages/${pageId}/${name}`] = text;
  assert.deepStrictEqual(host.stagingState().tree, expected, 'the reverse-resolved source and the config, as the held tree has them');
});

test('a staging sink refuses a page file the session lost, and a session write failure is the read\'s', async () => {
  const app = pagesApp([SWAP_A, SWAP_B]);
  const options = { genpage: swapGenpage(), outDir: HELD_OUT, appId: app.appId, appUnique: app.appUnique };
  const lost = { write: async () => {}, read: async () => null };
  await assert.rejects(readModelApp(app.sdk, options, { parser: loadPageParser, services, pageSink: stagingPageSink(lost, services.parseUrl) }), { code: 'ENOENT' });
  const failing = { write: async () => { throw new Error('injected staging failure'); }, read: async () => null };
  await assert.rejects(readModelApp(app.sdk, { ...options, genpage: swapGenpage() }, { parser: loadPageParser, services, pageSink: stagingPageSink(failing, services.parseUrl) }), /injected staging failure/);
});

test('readPreviousPageKeys is (specPath, appUnique[, options]) and refuses a hard link or a folder at app-spec.json without reading it', (t) => {
  assert.strictEqual(readPreviousPageKeys.length, 2);
  const dir = makeTempDir('dl-split-keys-');
  const elsewhere = path.join(dir, 'elsewhere.json');
  fs.writeFileSync(elsewhere, keyedSpec([{ key: 'alpha', pageId: SWAP_A }]));
  const specPath = path.join(dir, 'app-spec.json');
  fs.linkSync(elsewhere, specPath);
  const reads = [];
  const real = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', function traced(p, ...rest) {
    reads.push(path.basename(String(p)));
    return real.call(this, p, ...rest);
  });
  const linked = readPreviousPageKeys(specPath, 'test_pages');
  assert.match(String(linked.problem), /^it is not a regular file with one name \(/);
  assert.strictEqual(linked.keys.size, 0);
  fs.rmSync(specPath);
  fs.mkdirSync(specPath);
  assert.match(String(readPreviousPageKeys(specPath, 'test_pages').problem), /^it is not a regular file with one name \(/);
  assert.deepStrictEqual(reads, [], 'a refused name is not read');
  fs.rmdirSync(specPath);
  fs.copyFileSync(elsewhere, specPath);
  assert.deepStrictEqual([...readPreviousPageKeys(specPath, 'test_pages').keys], [[SWAP_A, 'alpha']]);
});

test('in a cold process readModelApp reaches no file system and reads no process property, and asks the parser it is handed for a page the lexer guessed on', () => {
  const env = { ...process.env };
  delete env.MODEL_APPS_LEXER_ALONE;
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [COLD, ...args], { encoding: 'utf8', env }));
  const handed = run();
  assert.deepStrictEqual(handed.violations, []);
  assert.strictEqual(handed.thrown, null);
  assert.strictEqual(handed.ok, true, handed.error);
  assert.ok(handed.parserCalls >= 1, 'the page needs the parser');
  // Settled by the parser: the lexer alone trusts nothing after its guess, so it would leave the id where it is.
  assert.match(handed.pageFiles.find((p) => p.pageId === SWAP_A).files['page.tsx'], /pageId:"PAGEREF_[a-z0-9_]+"/);
  assert.deepStrictEqual(linesIn(handed.warnings, HELD_OUT), BEFORE['warnings-unstaged'].lines);
  // Handed no parser, the page that needs one is a refusal that names it, at the point the download would have loaded the compiler.
  const none = run('no-parser');
  assert.deepStrictEqual(none.violations, []);
  assert.strictEqual(none.thrown, null);
  assert.strictEqual(none.ok, false);
  assert.strictEqual(none.code, 'PAGE_PARSER_REQUIRED');
  assert.match(none.error, new RegExp(`page "Alpha" \\(${SWAP_A}\\)`));
  assert.deepStrictEqual(linesIn(none.warnings, HELD_OUT), BEFORE['warnings-unstaged'].lines.slice(0, 1));
  // A parser that loads late is loaded once, when the first page needs it, and the page is read again with it: the same files, the same
  // warnings as a parser handed in loaded.
  const lazy = run('lazy-parser');
  assert.deepStrictEqual(lazy.violations, []);
  assert.strictEqual(lazy.thrown, null);
  assert.strictEqual(lazy.ok, true, lazy.error);
  assert.strictEqual(lazy.ensureCalls, 1);
  assert.deepStrictEqual(lazy.pageFiles, handed.pageFiles);
  assert.deepStrictEqual(lazy.warnings, handed.warnings);
});

test('in a cold process the engine\'s own readModelApp, taken off engine/read/model-app.js, reaches no file system either, with the same answer', () => {
  const env = { ...process.env };
  delete env.MODEL_APPS_LEXER_ALONE;
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [COLD, ...args], { encoding: 'utf8', env }));
  const viaEntry = run();
  for (const mode of [[], ['no-parser'], ['lazy-parser']]) {
    const engine = run(...mode, 'engine');
    assert.deepStrictEqual(engine.violations, [], mode.join(' '));
    assert.strictEqual(engine.thrown, null, mode.join(' '));
    if (!mode.length) {
      assert.strictEqual(engine.ok, true, engine.error);
      assert.deepStrictEqual(engine.pageFiles, viaEntry.pageFiles);
      assert.deepStrictEqual(engine.warnings, viaEntry.warnings);
    }
  }
});
