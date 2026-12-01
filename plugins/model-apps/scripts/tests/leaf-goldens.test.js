'use strict'; // @test area=engine-core layer=unit kind=golden
// The impure leaf modules (hash, content-hash, the App Spec host facts, the command-state approvals, the AI app-scope proof, the culture
// table) are made loadable in the engine with their answers unchanged: the same hashes, the same canonical JSON under an approval, the same
// error words. The vectors (helpers/leaf-vectors.js) were run on the code as it was before, and fixtures/leaf-goldens.json is what it
// answered. Here they run again, in Node over the library modules every importer still requires, and in a bare V8 realm over the pure
// halves, and each answer must be that fixture byte for byte.
//
// `node scripts/tests/leaf-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE, before the change;
// running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('./helpers/leaf-vectors.js');
const { createBareRealm, moduleTexts } = require('./helpers/bare-commonjs.js');
const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'leaf-goldens.json');
const MANIFESTS = [path.join(PLUGIN, '.plugin', 'plugin.json'), path.join(PLUGIN, '.claude-plugin', 'plugin.json')];
const lib = (name) => require(`../lib/${name}.js`);

// The library App Spec binding as it answers with a manifest that holds `version` (null: no readable manifest). The binding reads
// the manifest through fs.readFileSync, looked up at call time, once per load, so it is loaded afresh with the read stubbed.
async function withManifest(run) {
  const real = fs.readFileSync;
  let current = null;
  fs.readFileSync = function readFileSync(file, ...rest) {
    if (MANIFESTS.includes(path.resolve(String(file)))) {
      if (current === null) throw Object.assign(new Error('ENOENT: stubbed'), { code: 'ENOENT' });
      return JSON.stringify({ name: 'model-apps', version: current });
    }
    return real.call(this, file, ...rest);
  };
  const modulePath = require.resolve('../lib/app-spec.js');
  const saved = require.cache[modulePath];
  try {
    return await run((version) => {
      current = version;
      delete require.cache[modulePath];
      return require(modulePath);
    });
  } finally {
    fs.readFileSync = real;
    require.cache[modulePath] = saved;
  }
}

// The library proof, with the timer it waits on recording each wait and firing at once.
async function nodeProof() {
  const waits = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => { waits.push(ms); return real(fn, 0, ...args); };
  try {
    return await V.aiProofVectors(lib('ai-app-settings').proveAppOverride, waits);
  } finally {
    globalThis.setTimeout = real;
  }
}

async function nodeAnswers() {
  return {
    hash: V.hashVectors(lib('hash')),
    contentHash: V.contentHashVectors(lib('content-hash')),
    appSpecVersions: await withManifest((hostFor) => V.appSpecVersionVectors(hostFor, require('../../engine/contract/app-spec.js'))),
    commandState: V.commandStateVectors(lib('command-state-contract')),
    aiProof: await nodeProof(),
    cultures: V.cultureVectors(lib('lcid-cultures')),
    featureFlags: V.featureFlagVectors(lib('feature-flags')),
    node: V.nodeVectors({
      hash: lib('hash'), contentHash: lib('content-hash'), appSpec: lib('app-spec'), commandState: lib('command-state-contract'), featureFlags: lib('feature-flags'),
      appComponents: lib('app-components'), aiAppSettings: lib('ai-app-settings'), lcidCultures: lib('lcid-cultures'),
    }),
  };
}

if (process.argv.includes('--write')) {
  nodeAnswers().then((answers) => {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, JSON.parse(v)])), null, 1)}\n`);
    process.stdout.write(`wrote ${path.relative(PLUGIN, FIXTURE)}\n`);
  });
} else {
  const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const same = (group, answer) => assert.deepStrictEqual(JSON.parse(answer), golden[group], group);

  test('Node: every library module answers as it did before it was made pure', async () => {
    const answers = await nodeAnswers();
    assert.deepStrictEqual(Object.keys(answers).sort(), Object.keys(golden).sort());
    for (const [group, answer] of Object.entries(answers)) same(group, answer);
  });

  // The modules purified where they stand, loaded in a vm context with nothing of Node in it: a require of a Node built-in, or of a
  // file not handed in, is refused there and recorded.
  test('bare V8: hash and the culture table answer the goldens with nothing of Node', () => {
    const roots = ['scripts/lib/hash.js', 'scripts/lib/lcid-cultures.js'];
    const realm = createBareRealm({ texts: moduleTexts(roots) });
    same('hash', realm.run(`(${V.hashVectors})`)(realm.require('scripts/lib/hash.js')));
    same('cultures', realm.run(`(${V.cultureVectors})`)(realm.require('scripts/lib/lcid-cultures.js')));
    assert.deepStrictEqual([...realm.refused], [], 'requires the realm refused (a reach for Node)');
    assert.deepStrictEqual(realm.injected, []);
  });

  // The pure halves, bundled and run in the strict realm a hosting worker's V8 is: no URL, Date, Intl locale or Node global, and only
  // realm values cross (a JSON text in, a JSON text out). The URL port there answers from a table Node's own URL parser filled while the
  // same vectors ran over the same module in Node, so the realm parses exactly what Node parsed and nothing else.
  test('hosted V8: the pure halves answer the goldens through their ports', async () => {
    const { parse } = require('../host/node/url.js');
    const commandStateEngine = require('../../engine/contract/command-state-contract.js');
    const table = {};
    const recording = { parse: (text, base) => { const facts = parse(text, base); table[text] = facts; return facts; } };
    V.commandStateVectors(bindCommandState(commandStateEngine, recording));

    const { realm, engine, trespass } = createHostedRealm({
      entries: {
        contentHash: 'state/content-hash.js',
        sha256: 'support/sha256.js',
        appSpec: 'contract/app-spec.js',
        appSpecHost: 'contract/app-spec-host.js',
        commandState: 'contract/command-state-contract.js',
        ai: 'features/app/ai-app-settings.js',
      },
    });
    const run = (fn, ...args) => realm.evaluate(`(${fn})`, { filename: 'leaf-vectors.js', owner: 'harness' })(...args);
    const inRealm = (source) => realm.evaluate(`(${source})`, { filename: 'leaf-goldens-binding.js', owner: 'harness' });

    const contentHash = inRealm(`function (E, S) { return E.createContentHash({ sha256: S.sha256Hex, resolveAppSource: function () { throw new Error('no files here'); } }); }`)(engine.contentHash, engine.sha256);
    same('contentHash', run(V.contentHashVectors, contentHash));

    const hostFor = inRealm(`function (H, contract, parseText) {
      var parse = function (text) { throw new TypeError('no URL in this realm: ' + parseText); };
      return function (version) {
        return H.hostAppSpec({ readPluginVersion: function () { return typeof version === 'string' ? version : null; }, parseUrl: parse });
      };
    }`)(engine.appSpecHost, engine.appSpec, 'unused');
    same('appSpecVersions', run(V.appSpecVersionVectors, hostFor, engine.appSpec));

    const bound = inRealm(`function (E, json) {
      var table = JSON.parse(json);
      var url = { parse: function (text) { if (!Object.prototype.hasOwnProperty.call(table, text)) throw new Error('unrecorded URL ' + text); return table[text]; } };
      return (${bindCommandState})(E, url);
    }`)(engine.commandState, JSON.stringify(table));
    same('commandState', run(V.commandStateVectors, bound));

    const proof = inRealm(`function (ai) {
      var waits = [];
      var wait = function (ms) { waits.push(ms); return Promise.resolve(); };
      return { waits: waits, prove: function (read, id, setting, opts) { return ai.proveAppOverride(read, id, setting, opts, wait); } };
    }`)(engine.ai);
    same('aiProof', await run(V.aiProofVectors, proof.prove, proof.waits));

    assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
  });
}

// The command-state approvals as the library exports them, with the origin read through `url` (a url port).
function bindCommandState(E, url) {
  return Object.assign({}, E, {
    canonicalOrigin: (value) => E.canonicalOrigin(value, url),
    commandStateApprovalKey: (fields) => E.commandStateApprovalKey(fields, url),
    commandTablePublishApprovalKey: (fields) => E.commandTablePublishApprovalKey(fields, url),
  });
}
