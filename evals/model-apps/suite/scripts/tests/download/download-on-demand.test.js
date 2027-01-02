'use strict'; // @test area=download layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Four host modules a download does not use on an ordinary run are loaded by the command only when something asks for them:
//   scripts/host/download-read.js and typescript-views.js  the command line's page parser, when a page's navigation is read only with
//                                                          it (host/app-read-download.js vendoredCompiler().load), or when a caller
//                                                          takes nodeReadServices / loadPageParser off the entry's exports;
//   scripts/host/app-components.js                         when a caller takes appComponentEntities off the entry's exports;
//   scripts/host/request-http.js                           when a run is handed a caller's own transport (the lifecycle harness's).
// What this holds, each where it is decided:
//   - the command run on an ordinary small download loads none of the four and no more than SMALL_DOWNLOAD_MODULES plugin files,
//     still adopts the plugin version as its host loads, and writes what a download writes;
//   - a page only the parser reads loads the parser on that demand, and the download answers exactly its recorded golden (the
//     differential oracle, helpers/download-oracle.js); a page the lexer reads alone loads none of it;
//   - MODEL_APPS_LEXER_ALONE is still taken as the command starts: changed after that, the parser does as the starting value said;
//   - a damaged page-parser module fails the download that needs it; it is not taken for the parser's own refusal;
//   - the command's exports: the same keys in the same order as when the entry is required by another module (which still loads
//     the modules at once, as plain data properties), each the defining module's own function, replaceable, and each read
//     handed out prepared;
//   - a caller's transport has request-http.js loaded before the stale page stages are cleaned up and before the first request; it
//     is asked for one reading per download and one http port per run;
//   - a caller's own error stream is made blocking before the download's result is printed, with nothing written between them.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runFolderRelative } = require('../helpers/run-folder.js');
const { measure } = require('../helpers/memory-budget.js');
const { MANAGED_MODULES } = require('../helpers/managed-load-probe.js');
const oracle = require('../helpers/download-oracle.js');
const { recordWithoutKnownLookups } = require('../helpers/known-lookups.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const ENTRY = path.join(PLUGIN, 'scripts', 'download-model-app.js');
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'module-count-preload.js');
const pluginRelative = runFolderRelative(PLUGIN);
const ON_DEMAND = ['scripts/host/download-read.js', 'scripts/host/typescript-views.js', 'scripts/host/app-components.js', 'scripts/host/request-http.js'];
const PARSER = ['scripts/host/download-read.js', 'scripts/host/typescript-views.js'];
const HOST_SIGNED = ['engine/ports/http-signed.js', 'engine/transport/host-signed-run.js'];
// The plugin files (.js and .json) the command's process had loaded on the ordinary small download (memory-budget `download small`),
// at its first output and when it exited: a ceiling with no head-room, measured on Windows with Node 26. It was 304 when the four
// loaded with the entry and its host. The sign-in loads the exit-cleanup module to end the token reader on interruption.
const SMALL_DOWNLOAD_MODULES = 301;
const skipOracle = recordingsSkip('download-oracle');

const work = makeTempDir('dl-on-demand-');
const childEnv = () => {
  const { NODE_TEST_CONTEXT, NODE_OPTIONS, ...env } = process.env;
  return { ...env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
};
const helper = (name, text) => { const file = path.join(work, name); fs.writeFileSync(file, text, 'utf8'); return file; };
const recordsOf = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const ownRecord = (records) => {
  const own = records.filter((r) => r.main && pluginRelative(r.main) === 'scripts/download-model-app.js');
  assert.equal(own.length, 1, 'one process ran the command');
  return { first: own[0].first && own[0].first.map(pluginRelative).filter(Boolean), loaded: own[0].loaded.map(pluginRelative).filter(Boolean) };
};

// Flips MODEL_APPS_LEXER_ALONE ('on' sets it, 'off' clears it) once the command's own script has run its top level - after the
// command started, before any page asked for the parser.
const FLIP = helper('flip-lexer-alone.js', `'use strict';
const Module = require('node:module');
const realLoad = Module._load;
Module._load = function flipAfterEntry(request, parent, isMain) {
  const exports = realLoad.apply(this, arguments);
  if (isMain) { if (process.env.FLIP_LEXER_ALONE === 'off') delete process.env.MODEL_APPS_LEXER_ALONE; else process.env.MODEL_APPS_LEXER_ALONE = '1'; }
  return exports;
};
`);
// Every load of scripts/host/download-read.js throws, as a damaged installation's would.
const DAMAGED_PARSER = helper('damaged-download-read.js', `'use strict';
const Module = require('node:module');
const realLoad = Module._load;
Module._load = function damagedLoad(request, parent, isMain) {
  let file = null;
  try { file = Module._resolveFilename(request, parent, isMain); } catch { /* left to the real load */ }
  if (file && /[\\\\/]scripts[\\\\/]host[\\\\/]download-read\\.js$/i.test(file)) throw new Error('download-on-demand: download-read.js is damaged');
  return realLoad.apply(this, arguments);
};
`);
// What the command's exports hold, taken as a library caller takes them: run as \`node --require <this> <entry>\` (the command, which
// answers its usage) or \`node <this> import <entry>\` (the entry required by another module). Writes one JSON object to EXPORTS_OUT.
const EXPORTS_PROBE = helper('exports-probe.js', `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const NAMES = ['appComponentEntities', 'nodeReadServices', 'loadPageParser'];
const OWNER = { appComponentEntities: 'app-components.js', nodeReadServices: 'download-read.js', loadPageParser: 'download-read.js' };
async function inspect(ex, entry) {
  const host = (f) => path.join(path.dirname(entry), 'host', f);
  const cached = () => ['download-read.js', 'typescript-views.js', 'app-components.js', 'request-http.js', 'lexer-alone.js'].filter((f) => require.cache[host(f)]);
  const shape = (n) => { const d = Object.getOwnPropertyDescriptor(ex, n); return d ? ('get' in d ? 'accessor' : \`data \${d.writable} \${d.enumerable} \${d.configurable}\`) : 'none'; };
  const out = { keys: Object.keys(ex), before: Object.fromEntries(NAMES.map((n) => [n, shape(n)])), cachedAtStart: cached() };
  const readDashboards = ex.readDashboards;
  out.prepared = readDashboards === require(path.join(path.dirname(entry), '..', 'engine', 'read', 'dashboards.js')).readDashboards;
  out.cachedAfterPrepare = cached();
  const empty = fs.mkdtempSync(path.join(process.env.EXPORTS_TMP, 'pages-'));
  out.parsedEmpty = ex.parseDownloadedPages(empty, empty, null, []);
  out.cachedAfterParse = cached();
  out.taken = {};
  const constructible = (f) => { try { Reflect.construct(String, [], f); return true; } catch { return false; } };
  for (const n of NAMES) {
    const fn = ex[n];
    const owner = require(host(OWNER[n]));
    out.taken[n] = { function: typeof fn === 'function', same: fn === owner[n], again: ex[n] === fn, length: fn.length, ownerLength: owner[n].length, constructible: constructible(fn) === constructible(owner[n]), after: shape(n) };
  }
  out.cachedAfterTaking = cached();
  out.parseUrl = typeof ex.nodeReadServices().parseUrl;
  const failing = { dataverse: { get: async () => { throw new Error('layer read refused'); } }, queryRecords: async () => [] };
  const written = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  try { out.defaultResult = await ex.appComponentEntities(failing, '00000000-0000-4000-8000-0000000000aa'); } finally { process.stderr.write = write; }
  const handed = [];
  out.suppliedResult = await ex.appComponentEntities(failing, '00000000-0000-4000-8000-0000000000aa', (m) => handed.push(m));
  out.defaultWarnings = written;
  out.handed = handed;
  for (const n of NAMES) ex[n] = \`replaced \${n}\`;
  out.reassigned = NAMES.every((n) => ex[n] === \`replaced \${n}\`);
  return out;
}
const done = (out) => fs.writeFileSync(process.env.EXPORTS_OUT, JSON.stringify(out));
if (require.main === module) {
  const entry = process.argv[3];
  inspect(require(entry), entry).then(done);
} else {
  // The command answers its usage and exits; its exit is held until the exports have been inspected.
  // A preload's require.main is not the command's: the command's module is the one loaded as main.
  const Module = require('node:module');
  const realLoad = Module._load;
  let main = null;
  Module._load = function mainOf(request, parent, isMain) {
    const exports = realLoad.apply(this, arguments);
    if (isMain) main = { exports, filename: Module._resolveFilename(request, parent, isMain) };
    return exports;
  };
  const realExit = process.exit;
  let code = 0;
  process.exit = (c) => { code = c; };
  process.once('beforeExit', async () => {
    done({ code, ...(await inspect(main.exports, main.filename)) });
    realExit.call(process, code);
  });
}
`);

function exportsOf(mode) {
  const out = path.join(work, `exports-${mode}.json`);
  const args = mode === 'import' ? [EXPORTS_PROBE, 'import', ENTRY] : ['--require', EXPORTS_PROBE, ENTRY];
  const r = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 120000, env: { ...childEnv(), EXPORTS_OUT: out, EXPORTS_TMP: work } });
  assert.ok(fs.existsSync(out), `${mode}: the probe wrote nothing\n${r.stderr}`);
  return { ...JSON.parse(fs.readFileSync(out, 'utf8')), status: r.status, stderr: r.stderr };
}

test('the command on a small download loads none of the four, no more plugin files than its pin, and writes what a download writes', async () => {
  const measured = await measure({
    command: 'download', input: 'small', traceGc: false,
    nodeFlags: ['--require', PRELOAD],
    env: (run) => ({ MODULE_COUNT_FILE: path.join(run, 'modules.jsonl') }),
    inspect: ({ run }) => ({
      records: recordsOf(path.join(run, 'modules.jsonl')),
      spec: JSON.parse(fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8')),
      baseline: fs.existsSync(path.join(run, 'out', '.maker-workspace', 'last-applied.json')),
    }),
  });
  assert.equal(measured.status, 0, measured.stderr.slice(-2000));
  assert.equal(measured.requests, 58, 'seven platform collection names need no metadata lookup');
  assert.equal(measured.inspected.spec.app.uniqueName, 'contoso_memoryreview', 'the spec was written');
  assert.ok(measured.inspected.baseline, 'and its baseline');
  const { first, loaded } = ownRecord(measured.inspected.records);
  assert.ok(Array.isArray(first), 'the command wrote its answer');
  if (process.env.MODULE_COUNT_PRINT) process.stdout.write(`download small: ${first.length} at first output, ${loaded.length} at exit\n`);
  assert.deepEqual(ON_DEMAND.filter((rel) => first.includes(rel)), [], 'none of the four had loaded when the command first answered');
  assert.deepEqual(ON_DEMAND.filter((rel) => loaded.includes(rel)), [], 'none of the four had loaded when the command exited');
  assert.ok(first.length <= SMALL_DOWNLOAD_MODULES, `${first.length} plugin files at first output, more than the pin of ${SMALL_DOWNLOAD_MODULES}`);
  assert.ok(loaded.length <= SMALL_DOWNLOAD_MODULES, `${loaded.length} plugin files at exit, more than the pin of ${SMALL_DOWNLOAD_MODULES}`);
  for (const rel of ['scripts/host/lexer-alone.js', 'scripts/host/app-spec.js', 'scripts/host/output-redaction.js']) assert.ok(loaded.includes(rel), `${rel} loaded`);
  // `loaded` is in the order the loads finished: the host's own require of host/app-spec.js adopts the plugin version as the host
  // loads, not when a run first asks for it.
  assert.ok(loaded.indexOf('scripts/host/app-spec.js') < loaded.indexOf('scripts/host/app-read-download.js'), 'the plugin version was adopted as the host loaded');
  assert.deepEqual([...MANAGED_MODULES, ...HOST_SIGNED].filter((rel) => loaded.includes(rel)), [], 'no managed-only or host-signed module loaded');
});

// One recorded case of the download's differential oracle run as the command, with the module recorder beside it: its record must be
// exactly the golden, and `loaded` is what the command's process had loaded when it exited.
async function oracleCase(name, { preloads = [], env = {} } = {}) {
  const root = makeTempDir(`dl-on-demand-${name}-`);
  const modules = path.join(root, 'modules.jsonl');
  const ran = await oracle.runCase(oracle.CASES[name], { root, preloads: [PRELOAD, ...preloads], env: { MODULE_COUNT_FILE: modules, ...env } });
  return { record: ran.record, ...ownRecord(recordsOf(modules)) };
}
const golden = (name) => oracle.recordText(recordWithoutKnownLookups(JSON.parse(fs.readFileSync(oracle.goldenFile(name), 'utf8'))));

test('a page whose navigation only the parser reads loads the parser on that demand, and the download is exactly its golden', { timeout: 240000, skip: skipOracle }, async () => {
  const ran = await oracleCase('kitchen', { env: { MODEL_APPS_LEXER_ALONE: '' } });
  assert.equal(oracle.recordText(ran.record), golden('kitchen'));
  for (const rel of PARSER) assert.ok(ran.loaded.includes(rel), `${rel} loaded for the page`);
  assert.ok(!ran.loaded.includes('scripts/host/app-components.js') && !ran.loaded.includes('scripts/host/request-http.js'), 'and nothing else of the four');
});

test('a page the lexer reads alone loads no part of the parser, and the download is exactly its golden', { timeout: 240000, skip: skipOracle }, async () => {
  const ran = await oracleCase('plain', { env: { MODEL_APPS_LEXER_ALONE: '' } });
  assert.equal(oracle.recordText(ran.record), golden('plain'));
  assert.deepEqual(ON_DEMAND.filter((rel) => ran.loaded.includes(rel)), []);
});

test('MODEL_APPS_LEXER_ALONE set after the command started does not turn the parser off: the download is still its golden', { timeout: 240000, skip: skipOracle }, async () => {
  const ran = await oracleCase('kitchen', { preloads: [FLIP], env: { MODEL_APPS_LEXER_ALONE: '', FLIP_LEXER_ALONE: 'on' } });
  assert.equal(oracle.recordText(ran.record), golden('kitchen'), 'the page was parsed, as the value the command started with said');
  for (const rel of PARSER) assert.ok(ran.loaded.includes(rel), `${rel} loaded for the page`);
});

test('MODEL_APPS_LEXER_ALONE cleared after the command started does not turn the parser on: the download is still its golden', { timeout: 240000, skip: skipOracle }, async () => {
  const ran = await oracleCase('provenance-missing-lexer-alone', { preloads: [FLIP], env: { FLIP_LEXER_ALONE: 'off' } });
  assert.equal(oracle.recordText(ran.record), golden('provenance-missing-lexer-alone'), 'the parser refused the page, as the value the command started with said');
  for (const rel of PARSER) assert.ok(ran.loaded.includes(rel), `${rel} loaded for the page`);
});

test('a page-parser module that cannot be loaded fails the download that needs it, rather than being read as the parser\'s refusal', { timeout: 240000, skip: skipOracle }, async () => {
  const ran = await oracleCase('kitchen', { preloads: [DAMAGED_PARSER], env: { MODEL_APPS_LEXER_ALONE: '' } });
  assert.notEqual(ran.record.exit, 0, 'the download failed');
  assert.match(JSON.stringify(ran.record.stderr), /download-read\.js is damaged/, 'and said why');
  assert.equal(ran.record.files['out/app-spec.json'], undefined, 'nothing was written');
});

test('the command\'s exports: the same keys in the same order as an imported entry\'s, each the defining module\'s function, loaded when taken', () => {
  const imported = exportsOf('import');
  const direct = exportsOf('direct');
  assert.equal(direct.code, 1, 'the command answered its usage');
  assert.match(direct.stderr, /^Usage: node download-model-app\.js/);
  assert.deepEqual(direct.keys, imported.keys, 'the same keys in the same order');
  // Required by another module, the entry loads both modules at once and exports plain data properties, as it always did.
  assert.deepEqual(imported.cachedAtStart, ['download-read.js', 'typescript-views.js', 'app-components.js', 'lexer-alone.js']);
  for (const shape of Object.values(imported.before)) assert.equal(shape, 'data true true true');
  // Run as the command, neither had loaded, and the three exports load them when taken.
  assert.deepEqual(direct.cachedAtStart, ['lexer-alone.js'], 'the command loaded only the switch the parser reads');
  for (const shape of Object.values(direct.before)) assert.equal(shape, 'accessor');
  for (const out of [imported, direct]) {
    assert.ok(out.prepared, 'a read handed out is the defining module\'s, prepared');
    assert.deepEqual(out.parsedEmpty, [], 'parseDownloadedPages has its default URL parser');
    for (const [name, taken] of Object.entries(out.taken)) {
      assert.deepEqual(taken, { function: true, same: true, again: true, length: taken.ownerLength, ownerLength: taken.ownerLength, constructible: true, after: 'data true true true' }, name);
    }
    assert.equal(out.parseUrl, 'function');
    assert.deepEqual(out.defaultResult, []);
    assert.deepEqual(out.suppliedResult, []);
    assert.ok(out.handed.length > 0, 'a supplied warn is handed each note');
    assert.deepEqual(out.defaultWarnings, out.handed.map((m) => `WARNING: ${m}\n`), 'with none, each note is a WARNING line on stderr');
    assert.ok(out.reassigned, 'each export can be replaced');
  }
  assert.deepEqual(direct.cachedAfterPrepare, ['lexer-alone.js'], 'taking a read loads none of them');
  assert.deepEqual(direct.cachedAfterParse, ['download-read.js', 'typescript-views.js', 'lexer-alone.js'], 'parseDownloadedPages loaded its URL parser');
  assert.deepEqual(direct.cachedAfterTaking, ['download-read.js', 'typescript-views.js', 'app-components.js', 'lexer-alone.js']);
});

test('the host required directly takes MODEL_APPS_LEXER_ALONE as it loads, and leaves the parser and request-http.js to their demand', () => {
  const script = `
delete process.env.MODEL_APPS_LEXER_ALONE;
const path = require('node:path');
const host = (f) => path.join(${JSON.stringify(path.join(PLUGIN, 'scripts', 'host'))}, f);
require(host('app-read-download.js'));
const cached = ['download-read.js', 'typescript-views.js', 'request-http.js', 'lexer-alone.js'].filter((f) => require.cache[host(f)]);
process.env.MODEL_APPS_LEXER_ALONE = '1';
const enabled = require(host('typescript-views.js')).parserCheckEnabled();
process.stdout.write(JSON.stringify({ cached, enabled }));`;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 60000, env: childEnv() });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { cached: ['lexer-alone.js'], enabled: true });
});

test('a caller\'s transport: request-http.js loads before the stale page stages are cleaned up and before the first request; one reading, one port per run', { timeout: 240000 }, async () => {
  const requestHttpFile = path.join(PLUGIN, 'scripts', 'host', 'request-http.js');
  assert.equal(require.cache[requestHttpFile], undefined, 'nothing in this process had loaded request-http.js');
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
  const events = [];
  let downloading = false;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('dl-on-demand-transport-'), {
    observer: { transport: (request) => (...args) => { if (downloading && !events.includes('first request')) events.push('first request'); return request(...args); } },
  });
  const spec = kitchenSinkSpec();
  const built = await harness.build(spec);
  assert.equal(built.result.ok, true, JSON.stringify(built.result.steps || built.result).slice(0, 2000));
  assert.equal(require.cache[requestHttpFile], undefined, 'nor had the harness or the build');
  const outDir = makeTempDir('dl-on-demand-transport-out-');
  const counts = { requestReading: 0, requestHttp: 0 };
  let wrapped = null;
  const realLoad = Module._load;
  const realReaddir = fs.readdirSync;
  Module._load = function countedRequestHttp(request, parent, isMain) {
    const exports = realLoad.apply(this, arguments);
    let file = null;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { /* answered by the real load */ }
    if (file !== requestHttpFile) return exports;
    if (!wrapped) {
      events.push('request-http.js loaded');
      wrapped = {
        ...exports,
        requestReading: (...args) => { counts.requestReading += 1; return exports.requestReading(...args); },
        requestHttp: (...args) => { counts.requestHttp += 1; return exports.requestHttp(...args); },
      };
    }
    return wrapped;
  };
  // The stale page stages are found by listing the output folder from host/node/page-tree-swap.js removeStalePageStages, which lists it by its real
  // name (host/safe-fs.js assertSafeOutputDir): the temporary folder's own may go through a link (macOS: /var) or be a short name (Windows: RUNNER~1).
  const outReal = fs.realpathSync.native(outDir);
  fs.readdirSync = function listed(dir, ...rest) {
    if (path.resolve(String(dir)) === outReal && /page-tree-swap\.js/.test(new Error().stack)) events.push('stale page stages listed');
    return realReaddir.call(this, dir, ...rest);
  };
  let downloaded;
  downloading = true;
  try {
    // By its display name: the first run finds the app under another unique name, and a second run is opened for it.
    downloaded = await harness.download(spec.app.name, outDir);
  } finally {
    downloading = false;
    Module._load = realLoad;
    fs.readdirSync = realReaddir;
  }
  assert.equal(downloaded.emitted && downloaded.emitted.ok, true, downloaded.stderr.slice(-2000));
  assert.equal(downloaded.spec.app.name, spec.app.name, 'the app was found by its display name');
  assert.deepEqual(events.slice(0, 3), ['request-http.js loaded', 'stale page stages listed', 'first request']);
  assert.deepEqual(counts, { requestReading: 1, requestHttp: 2 }, 'one reading for the download, one http port for each of its two runs');
});

// Kept last: the download below loads request-http.js in this process, which the test above needs not yet loaded.
test('a caller\'s own error stream is made blocking before the download\'s result is printed, with nothing written between them', { timeout: 240000 }, async () => {
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('dl-on-demand-streams-'));
  const spec = kitchenSinkSpec();
  const built = await harness.build(spec);
  assert.equal(built.result.ok, true, JSON.stringify(built.result.steps || built.result).slice(0, 2000));
  const order = [];
  const text = [];
  const stream = { _handle: { setBlocking: (on) => { order.push(`stderr blocking ${on}`); return 0; } }, write: (t) => { order.push('stderr write'); text.push(String(t)); return true; } };
  const write = process.stderr.write;
  process.stderr.write = (t) => { text.push(String(t)); return true; };
  try {
    await require(ENTRY).main({
      argv: ['--env', org.origin, '--app', spec.app.name, '--out', makeTempDir('dl-on-demand-streams-out-')],
      stderr: stream,
      exit: (code) => { throw new Error(`download exited ${code}: ${text.join('')}`); },
      emitResult: (ok) => { order.push(`result ${ok}`); },
      preflightAuth: async () => ({ ok: true }),
      transport: harness.commandLineTransport(),
    });
  } finally {
    process.stderr.write = write;
  }
  assert.ok(order.includes('result true'), text.join('').slice(-2000));
  assert.deepEqual(order.slice(order.lastIndexOf('stderr blocking true')), ['stderr blocking true', 'result true'], 'the stream is blocking before the result, and the result comes next');
});