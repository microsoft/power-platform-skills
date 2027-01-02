'use strict'; // @test area=hosts layer=entry kind=behaviour
// A generative page is checked and prepared in a bare V8 realm — no Node API at all — and the answer is the one Node gives, byte for byte.
//
// The realm (helpers/bare-commonjs.js) is a `vm` context with only the ECMAScript built-ins (its `console` is deleted too) and a CommonJS loader
// running inside it over the module texts this file hands in. The host's jobs are what a hosted service would do: unpack the vendored compiler
// (brotli, a file read — Node here) and hand its TEXT in; the realm turns the text into the compiler (engine/pages/typescript-script.js). The two other
// capabilities a page check needs come in as ports: `hash` (engine/support/sha256.js, loaded in the realm) and the source as a string.
//
// Every committed page (samples and evaluation fixtures), and the generated pages on which the lexer guesses so the parser settles the guess (the
// parser path runs in the realm too), goes through: prepareGenpage (structure, nesting, parse diagnostics, RuntimeTypes, every hash), pageStructure,
// griffelStyleProblems, the navigation readers (targets, stray tokens, frontier, malformed refs, referenced keys) and pageScrollProblems.
require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const v8 = require('node:v8');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { createBareRealm, moduleTexts, PLUGIN } = require('../helpers/bare-commonjs.js');
const { committedPages } = require('../helpers/page-corpus.js');
const live = require('../helpers/live-shaped-pages.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');

const ROOTS = ['scripts/host/prepare-genpage.js', 'scripts/host/page-structure.js', 'engine/features/pages/griffel-styles.js', 'scripts/host/pageref-resolver.js',
  'scripts/host/page-scroll.js', 'engine/support/page-nesting.js', 'engine/support/sha256.js', 'engine/pages/typescript-script.js'];
// Two modules on the path kept OUT of the realm: the vendored compiler's loader, which is Node-only, and engine/support/hash.js — no longer
// Node-only, but the realm hands its hash in as a port (engine/support/sha256.js), so a path that reached the module instead of the port would be
// a page check that ignores its port. A path that reaches either fails in the realm and is recorded, so the byte-equal answers below are not an
// accident of a swallowed error.
const NODE_ONLY = ['scripts/host/typescript-compiler.js', 'engine/support/hash.js'];

// The checks, as ONE self-contained function, run as written in both realms: in Node over Node's modules, in the bare realm over the realm's.
// `req` takes a plugin-relative module path. `hash` is undefined in Node, so Node's crypto answers there (the old path, unchanged).
function checkPage(req, ts, hash, inputJson) {
  const input = JSON.parse(inputJson);
  const safe = (fn) => {
    try {
      return { value: fn() };
    } catch (error) {
      return { error: { name: error && error.name, code: error && error.code, message: String(error && error.message) } };
    }
  };
  const { prepareGenpage } = req('scripts/host/prepare-genpage.js');
  const { pageStructure } = req('scripts/host/page-structure.js');
  const { griffelStyleProblems } = req('engine/features/pages/griffel-styles.js');
  const nav = req('scripts/host/pageref-resolver.js');
  const { pageScrollProblems } = req('scripts/host/page-scroll.js');
  const deps = { typescript: ts };
  if (hash) deps.hash = hash;
  const prepared = { source: input.source, name: input.name, config: { dataSources: ['account'] }, navigation: { targetKeys: ['next'] } };
  if (input.runtimeTypes !== undefined) prepared.runtimeTypes = input.runtimeTypes;
  const options = { ts };
  return JSON.stringify({
    prepare: safe(() => prepareGenpage(prepared, deps)),
    structure: safe(() => pageStructure(input.source, options)),
    griffel: safe(() => griffelStyleProblems(input.source)),
    navigation: safe(() => ({
      targets: nav.extractNavTargets(input.source, options),
      stray: nav.strayPageRefs(input.source, options),
      frontier: nav.navigationFrontier(input.source, options),
      malformed: [...nav.navMalformedRefs(input.source, options)],
      keys: [...nav.navReferencedKeys(input.source, options)],
    })),
    scroll: safe(() => pageScrollProblems(input.source, options)),
  });
}

function corpus() {
  const pages = committedPages().map((p) => ({ ...p, kind: 'committed' }));
  const generated = [...live.RESOLVED_PAGES, ...live.REFUSED_PAGES, ...live.HIDDEN_CLOSING_TAG_PAGES, ...live.TYPE_HEAD_PAGES, ...live.TYPE_HEAD_HIDDEN_PAGES];
  generated.forEach((p, i) => pages.push({ id: `live-shaped#${i}`, source: p.code, runtimeTypes: undefined, kind: 'guessing' }));
  return pages.map((p) => ({ ...p, json: JSON.stringify({ source: p.source, name: p.id.split('/').pop().replace(/\.tsx$/, ''), runtimeTypes: p.runtimeTypes }) }));
}

function vendoredScript() {
  const dir = path.join(PLUGIN, 'scripts', 'vendor', 'typescript');
  return { text: zlib.brotliDecompressSync(fs.readFileSync(path.join(dir, 'typescript.min.js.br'))).toString('utf8'), version: require(path.join(dir, 'PROVENANCE.json')).version };
}

const gc = (() => {
  v8.setFlagsFromString('--expose-gc');
  return vm.runInNewContext('gc');
})();
const heapUsed = () => {
  gc();
  return process.memoryUsage().heapUsed;
};
const mb = (bytes) => Math.round(bytes / 1048576 * 10) / 10;
const ms = (value) => Math.round(value * 100) / 100;

test('every page is checked and prepared in a bare V8 realm with the answer Node gives, byte for byte', (t) => {
  const pages = corpus();
  const nodeTs = loadVendoredTypeScript();
  const nodeReq = (rel) => require(path.join(PLUGIN, rel));

  const heap0 = heapUsed();
  const unpackStart = performance.now();
  const script = vendoredScript();
  const unpackMs = performance.now() - unpackStart;
  const realm = createBareRealm({ texts: moduleTexts(ROOTS, { exclude: NODE_ONLY }) });
  realm.run('delete globalThis.console');
  const globals = realm.run('Object.getOwnPropertyNames(globalThis)');
  for (const name of ['process', 'require', 'Buffer', 'TextDecoder', 'TextEncoder', 'setTimeout', 'console', 'crypto', 'structuredClone', 'queueMicrotask', 'fetch', 'URL']) {
    assert.ok(!globals.includes(name), `the realm has no ${name}`);
  }
  const loadStart = performance.now();
  const bareTs = realm.require('engine/pages/typescript-script.js').typescriptFromScript(script.text, { version: script.version });
  const loadMs = performance.now() - loadStart;
  const heapCompiler = heapUsed();
  const bareHash = realm.require('engine/support/sha256.js').sha256Hex;
  const bareCheck = realm.run(`(${checkPage.toString()})`);
  const bareReq = realm.require;

  const timing = { node: [], bare: [] };
  const differ = [];
  const reachedNodeDefault = [];
  for (const page of pages) {
    let start = performance.now();
    const fromNode = checkPage(nodeReq, nodeTs, undefined, page.json);
    timing.node.push(performance.now() - start);
    start = performance.now();
    const fromBare = bareCheck(bareReq, bareTs, bareHash, page.json);
    timing.bare.push(performance.now() - start);
    if (fromNode !== fromBare) differ.push(page.id);
    // The old Node path, nothing injected (the vendored compiler, Node's crypto): the same answer, but for saying which compiler it used.
    const { prepareGenpage } = nodeReq('scripts/host/prepare-genpage.js');
    const prepared = JSON.parse(fromNode).prepare;
    const input = JSON.parse(page.json);
    const plain = { source: input.source, name: input.name, config: { dataSources: ['account'] }, navigation: { targetKeys: ['next'] }, ...(input.runtimeTypes !== undefined ? { runtimeTypes: input.runtimeTypes } : {}) };
    const old = JSON.parse(JSON.stringify(prepareGenpage(plain)));
    if (prepared.value) prepared.value.compiler.source = 'vendored';
    if (JSON.stringify(old) !== JSON.stringify(prepared.value)) reachedNodeDefault.push(page.id);
  }
  const heapAfter = heapUsed();
  // The comparison sees a port: a realm handed a different hash answers differently.
  assert.notStrictEqual(bareCheck(bareReq, bareTs, () => '0', pages[0].json), checkPage(nodeReq, nodeTs, undefined, pages[0].json));
  assert.deepStrictEqual(differ, [], 'pages whose answers differ between Node and the bare realm');
  assert.deepStrictEqual(reachedNodeDefault, [], 'pages the old Node path (nothing injected) answers differently');
  assert.deepStrictEqual([...realm.refused], [], 'requires the realm refused (a reach for Node)');
  assert.deepStrictEqual(realm.injected, [], 'globals injected into the realm');

  const committed = pages.filter((p) => p.kind === 'committed').length;
  const verdicts = pages.map((p) => JSON.parse(checkPage(nodeReq, nodeTs, undefined, p.json)).prepare.value?.ok);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const sorted = (list) => [...list].sort((a, b) => a - b);
  const p50 = (list) => sorted(list)[Math.floor(list.length / 2)];
  const report = {
    pages: pages.length, committed, guessing: pages.length - committed,
    preparedOk: verdicts.filter(Boolean).length, preparedRefused: verdicts.filter((v) => v === false).length,
    modulesHandedIn: Object.keys(moduleTexts(ROOTS, { exclude: NODE_ONLY })).length,
    unpackMs: ms(unpackMs), compilerLoadInRealmMs: ms(loadMs), compilerHeapMB: mb(heapCompiler - heap0),
    checkMsPerPage: { nodeP50: ms(p50(timing.node)), bareP50: ms(p50(timing.bare)), nodeTotal: ms(sum(timing.node)), bareTotal: ms(sum(timing.bare)) },
    heapGrowthAcrossCorpusMB: mb(heapAfter - heapCompiler),
  };
  t.diagnostic(`checks: ${JSON.stringify(report)}`);
  if (process.env.PAGES_POC_REPORT) fs.writeFileSync(path.join(process.env.PAGES_POC_REPORT, 'bare-checks.json'), JSON.stringify(report, null, 2));
});
