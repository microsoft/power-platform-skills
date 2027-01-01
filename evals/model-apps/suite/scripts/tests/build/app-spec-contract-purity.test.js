'use strict'; // @test area=build layer=unit kind=behaviour
// The App Spec contract (engine/contract/) is PURE: it validates, migrates and lints with the language alone, and keeps nothing
// from one call to the next. A hosted runtime that is a bare JavaScript engine — no `require`, no `process`, no file, no `URL`
// — must give exactly the answer Node gives. Three proofs:
//   1. statically, the transitive require closure of engine/contract/index.js stays inside the folder and reads no host global,
//      no clock, no randomness, and keeps no module-level state (helpers/contract-purity.js, which states its own limits);
//   2. behaviourally, the whole frozen corpus (helpers/app-spec-contract-corpus.js) run inside `vm.createContext({})`, stripped
//      of what V8 adds beyond ECMA-262, gives the recorded text for every case — the contract's sources are fed in through a
//      tiny CommonJS loader that runs in that context, so nothing the modules reach belongs to Node;
//   3. calls do not see each other (no cross-call state): the corpus in reverse order, the corpus twice in one context, and
//      two plugin versions back to back and interleaved all give what a fresh context gives.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { analyze } = require('../helpers/contract-purity.js');
const { readCorpus } = require('../helpers/app-spec-contract-corpus.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const CONTRACT = path.join(PLUGIN_ROOT, 'engine', 'contract');
const ENTRY = path.join(CONTRACT, 'index.js');
const corpus = readCorpus();

test('the contract closure requires only contract modules and keeps no state a static read can see', () => {
  const { modules, findings } = analyze(ENTRY);
  assert.deepStrictEqual(findings, []);
  for (const name of ['app-spec.js', 'spec-lint.js']) assert.ok(modules.has(name), name);
});

// The Node wrapper host/app-spec.js still reads the manifest, through host/plugin-version.js (node:fs, __dirname): that module sits beside
// the wrapper, so the check reads it as part of the wrapper's closure and refuses the wrapper for its reads, and the module for the same. The wrapper no longer keeps the version
// it read in a top-level `let` (that cache is a closure of engine/contract/app-spec-host.js now), so the module-state rules are shown to bite
// on a planted module of the same shape as the wrapper had: a top-level `let` cache assigned from inside a function.
test('the static check bites: the Node wrapper that reads the manifest is refused, and so is a module that caches in a top-level let', () => {
  const wrapper = analyze(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js')).findings.join('\n');
  assert.match(wrapper, /^plugin-version\.js:\d+ require\('node:fs'\) is not a module of the contract$/m);
  const reader = analyze(path.join(PLUGIN_ROOT, 'scripts', 'host', 'plugin-version.js')).findings.join('\n');
  for (const expected of [/require\('node:fs'\)/, /host global '__dirname'/]) assert.match(reader, expected);
  const dir = makeTempDir('contract-purity-state-');
  const planted = path.join(dir, 'cached.js');
  fs.writeFileSync(planted, "'use strict';\nlet cachedVersion;\nfunction version() {\n  if (cachedVersion === undefined) cachedVersion = '1.0.0';\n  return cachedVersion;\n}\nmodule.exports = { version };\n");
  const state = analyze(planted).findings.join('\n');
  for (const expected of [/top-level let/, /assigns top-level 'cachedVersion'/]) assert.match(state, expected);
});

// The CommonJS loader, run INSIDE the bare context: each module is a function compiled in that context, so `require`, `module`
// and `exports` are the context's own objects and a cycle resolves to the half-built exports, as Node's loader does.
const LOADER = `(function (factories) {
  const cache = Object.create(null);
  function load(name) {
    if (cache[name]) return cache[name].exports;
    if (typeof factories[name] !== 'function') throw new Error('not a contract module: ' + name);
    const module = { exports: {} };
    cache[name] = module;
    factories[name].call(module.exports, module.exports, (spec) => load(String(spec).replace(/^\\.\\//, '')), module);
    return module.exports;
  }
  return load;
})`;

// One case, as helpers/app-spec-contract-corpus.js#runCase runs it, but in the context: the spec and options are parsed by the
// context's JSON and the result is serialized by it, so only strings cross the boundary. `parseUrl` is the one host fact the
// contract takes: the host parses and returns the fields as JSON text (a primitive), and the context rebuilds a plain object.
const DRIVER = `(function (load, hostUrl, corpusText) {
  const contract = load('index.js');
  const corpus = JSON.parse(corpusText);
  const parseUrl = (text) => {
    const fields = hostUrl(String(text));
    if (fields === '') throw new TypeError('Invalid URL');
    return JSON.parse(fields);
  };
  return function runCase(index, pluginVersion) {
    const c = corpus.cases[index];
    const spec = JSON.parse(corpus.specs[c.spec]);
    const facts = Object.freeze({ pluginVersion, parseUrl });
    try {
      if (c.fn === 'validate') return JSON.stringify(contract.validateAppSpec(spec, c.opts === undefined ? undefined : JSON.parse(JSON.stringify(c.opts)), facts));
      if (c.fn === 'lint') return JSON.stringify(contract.lintAppSpec(spec));
      const out = contract.migrateAppSpec(spec);
      return JSON.stringify({ out, input: spec });
    } catch (e) {
      return JSON.stringify({ threw: String(e && e.message) });
    }
  };
})`;

// Globals V8 puts in every context that ECMA-262 does not define: a host may not have them, so the contract must not need them.
const NON_ECMA_GLOBALS = ['console', 'Intl', 'WebAssembly', 'Temporal'];

function hostUrl(text) {
  let url;
  try { url = new URL(text); } catch { return ''; }
  const { href, protocol, username, password, hostname, pathname, search, hash } = url;
  return JSON.stringify({ href, protocol, username, password, hostname, pathname, search, hash });
}

function bareContract() {
  const ctx = vm.createContext({});
  vm.runInContext(NON_ECMA_GLOBALS.map((g) => `delete globalThis.${g};`).join(''), ctx);
  const absent = ['require', 'module', 'exports', 'process', 'Buffer', 'URL', 'setTimeout', 'global', '__dirname', ...NON_ECMA_GLOBALS];
  assert.strictEqual(vm.runInContext(`[${absent.map((g) => `typeof ${g}`).join(',')}].join()`, ctx), absent.map(() => 'undefined').join());
  const factories = vm.runInContext('Object.create(null)', ctx);
  for (const name of analyze(ENTRY).modules.keys()) {
    factories[name] = vm.compileFunction(fs.readFileSync(path.join(CONTRACT, name), 'utf8'), ['exports', 'require', 'module'], { parsingContext: ctx, filename: `contract/${name}` });
  }
  const load = vm.runInContext(LOADER, ctx)(factories);
  return vm.runInContext(DRIVER, ctx)(load, hostUrl, JSON.stringify(corpus));
}

function differences(run, order, version = corpus.pluginVersion) {
  const bad = [];
  for (const i of order) {
    const got = run(i, version);
    if (got !== corpus.cases[i].out) bad.push({ i, fn: corpus.cases[i].fn, expected: corpus.cases[i].out.slice(0, 300), got: got.slice(0, 300) });
  }
  return bad;
}

const forward = corpus.cases.map((_, i) => i);

test('in a bare context, every corpus case gives the recorded result', () => {
  const bad = differences(bareContract(), forward);
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} of ${corpus.cases.length} cases differ`);
});

test('no call sees another: the corpus in reverse, and twice over in one context, gives the recorded results', () => {
  const run = bareContract();
  const reverse = [...forward].reverse();
  const bad = [...differences(run, reverse), ...differences(run, forward)];
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} cases differ`);
});

test('no call sees another: two plugin versions back to back and interleaved give what a fresh context gives', () => {
  const dependent = forward.filter((i) => corpus.cases[i].fn === 'validate' && /"minimumPluginVersion"/.test(corpus.specs[corpus.cases[i].spec]));
  const OLD = '0.0.1';
  const NEW = corpus.pluginVersion;
  const fresh = (version) => { const run = bareContract(); return dependent.map((i) => run(i, version)); };
  const expectedOld = fresh(OLD);
  const expectedNew = fresh(NEW);
  assert.notDeepStrictEqual(expectedOld, expectedNew, 'the version fact must change some answer, or this test proves nothing');
  assert.deepStrictEqual(expectedNew, dependent.map((i) => corpus.cases[i].out));

  const run = bareContract();
  assert.deepStrictEqual(dependent.map((i) => run(i, OLD)), expectedOld, 'old, first');
  assert.deepStrictEqual(dependent.map((i) => run(i, NEW)), expectedNew, 'new, after old');
  assert.deepStrictEqual(dependent.map((i) => run(i, OLD)), expectedOld, 'old, after new');
  const interleaved = dependent.map((i, k) => [run(i, OLD), run(i, NEW), k]);
  assert.deepStrictEqual(interleaved.map(([o]) => o), expectedOld, 'old, interleaved');
  assert.deepStrictEqual(interleaved.map(([, n]) => n), expectedNew, 'new, interleaved');
});

test('without a URL parser the contract fails closed: no URL is accepted', () => {
  const { isSafeHttpUrl } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
  assert.strictEqual(isSafeHttpUrl('https://contoso.example/'), false);
  assert.strictEqual(isSafeHttpUrl('https://contoso.example/', (t) => new URL(t)), true);
});

test('the contract\'s posix path normalization is Node\'s path.posix.normalize', () => {
  const { normalizePosix } = require('../../../../../../plugins/model-apps/engine/contract/app-source-path.js');
  const parts = ['', '.', '..', 'a', 'b', '...', '.a'];
  const seen = new Set();
  for (const lead of ['', '/', '//']) {
    for (const x of parts) for (const y of parts) for (const z of parts) for (const tail of ['', '/', '//']) {
      const text = `${lead}${x}/${y}//${z}${tail}`;
      for (const t of [text, text.replace(/^\//, ''), `${x}${tail}`, `${lead}${y}`]) {
        if (seen.has(t)) continue;
        seen.add(t);
        assert.strictEqual(normalizePosix(t), path.posix.normalize(t), JSON.stringify(t));
      }
    }
  }
});

test('the contract\'s theme palette slots are the vendored SDK\'s', () => {
  assert.deepStrictEqual([...require('../../../../../../plugins/model-apps/engine/contract/app-theme.js').THEME_PALETTE_SLOTS], [...require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').THEME_PALETTE_SLOTS]);
});
