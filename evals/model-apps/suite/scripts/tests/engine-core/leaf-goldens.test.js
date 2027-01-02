'use strict'; // @test area=engine-core layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The impure leaf modules (hash, content-hash, the App Spec host facts, the command-state approvals, the AI app-scope proof, the culture
// table) are made loadable in the engine with their answers unchanged: the same hashes, the same canonical JSON under an approval, the same
// error words. The vectors (helpers/leaf-vectors.js) were run on the code as it was before, and fixtures/leaf-goldens.json is what it
// answered. Here they run again, in Node over the library modules every importer still requires, and in a bare V8 realm over the pure
// halves, and each answer must be that fixture byte for byte.
//
// `node scripts/tests/engine-core/leaf-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE, before the change;
// running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../helpers/leaf-vectors.js');
const { createBareRealm, moduleTexts } = require('../helpers/bare-commonjs.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'leaf-goldens.json');
const MANIFESTS = [path.join(PLUGIN, '.plugin', 'plugin.json'), path.join(PLUGIN, '.claude-plugin', 'plugin.json')];
const lib = (name) => require(`../../../../../../plugins/model-apps/scripts/lib/${name}.js`);
const host = (name) => require(`../../../../../../plugins/model-apps/scripts/host/${name}.js`);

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
  const modulePath = require.resolve('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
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
    return await V.aiProofVectors(host('ai-app-settings').proveAppOverride, waits);
  } finally {
    globalThis.setTimeout = real;
  }
}

async function nodeAnswers() {
  return {
    hash: V.hashVectors(require('../../../../../../plugins/model-apps/engine/support/hash.js')),
    contentHash: V.contentHashVectors(host('content-hash')),
    appSpecVersions: await withManifest((hostFor) => V.appSpecVersionVectors(hostFor, require('../../../../../../plugins/model-apps/engine/contract/app-spec.js'))),
    commandState: V.commandStateVectors(host('command-state-contract')),
    aiProof: await nodeProof(),
    cultures: V.cultureVectors(host('lcid-cultures')),
    featureFlags: V.featureFlagVectors(host('feature-flags')),
    node: V.nodeVectors({
      hash: require('../../../../../../plugins/model-apps/engine/support/hash.js'), contentHash: host('content-hash'), appSpec: host('app-spec'), commandState: host('command-state-contract'), featureFlags: host('feature-flags'),
      appComponents: host('app-components'), aiAppSettings: host('ai-app-settings'), lcidCultures: host('lcid-cultures'),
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
    const roots = ['engine/support/hash.js', 'scripts/host/lcid-cultures.js'];
    const realm = createBareRealm({ texts: moduleTexts(roots) });
    same('hash', realm.run(`(${V.hashVectors})`)(realm.require('engine/support/hash.js')));
    same('cultures', realm.run(`(${V.cultureVectors})`)(realm.require('scripts/host/lcid-cultures.js')));
    assert.deepStrictEqual([...realm.refused], [], 'requires the realm refused (a reach for Node)');
    assert.deepStrictEqual(realm.injected, []);
  });

  // The pure halves, bundled and run in the strict realm a hosting worker's V8 is: no URL, Date, Intl locale or Node global, and only
  // realm values cross (a JSON text in, a JSON text out). The URL port there answers from a table Node's own URL parser filled while the
  // same vectors ran over the same module in Node, so the realm parses exactly what Node parsed and nothing else.
  test('hosted V8: the pure halves answer the goldens through their ports', async () => {
    const { parse } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
    const commandStateEngine = require('../../../../../../plugins/model-apps/engine/contract/command-state-contract.js');
    const approvalsEngine = require('../../../../../../plugins/model-apps/engine/contract/command-state-approvals.js');
    const table = {};
    const recording = { parse: (text, base) => { const facts = parse(text, base); table[text] = facts; return facts; } };
    V.commandStateVectors(bindCommandState(commandStateEngine, approvalsEngine, recording));

    const { realm, engine, trespass } = createHostedRealm({
      entries: {
        contentHash: 'state/content-hash.js',
        sha256: 'support/sha256.js',
        appSpec: 'contract/app-spec.js',
        appSpecHost: 'contract/app-spec-host.js',
        commandState: 'contract/command-state-contract.js',
        approvals: 'contract/command-state-approvals.js',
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

    const bound = inRealm(`function (E, A, json) {
      var table = JSON.parse(json);
      var url = { parse: function (text) { if (!Object.prototype.hasOwnProperty.call(table, text)) throw new Error('unrecorded URL ' + text); return table[text]; } };
      return (${bindCommandState})(E, A, url);
    }`)(engine.commandState, engine.approvals, JSON.stringify(table));
    same('commandState', run(V.commandStateVectors, bound));

    const proof = inRealm(`function (ai) {
      var waits = [];
      var wait = function (ms) { waits.push(ms); return Promise.resolve(); };
      return { waits: waits, prove: function (read, id, setting, opts) { return ai.proveAppOverride(read, id, setting, opts, wait); } };
    }`)(engine.ai);
    same('aiProof', await run(V.aiProofVectors, proof.prove, proof.waits));

    assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
  });

  // The culture table in the same realm, which has no Intl. With a names port it answers the goldens; without one (no `names`, or
  // null) a language has no name — the documented pure answer — and nothing reached for the host's Intl to find one.
  test('hosted V8: the culture table answers the goldens, and without a names port answers no names and reads no Intl', () => {
    const { realm, engine, trespass } = createHostedRealm({ entries: { lcid: 'support/lcid-cultures.js' } });
    same('cultures', realm.evaluate(`(${V.cultureVectors})`, { filename: 'leaf-vectors.js', owner: 'harness' })(engine.lcid));
    const unnamed = realm.evaluate(`(function (L) {
      return JSON.stringify({
        one: L.describeLanguage(1025),
        nulled: L.describeLanguage(1033, null),
        name: L.languageName('en-US'),
        environment: L.describeEnvironmentLanguages({ baseLanguage: 1033, provisioned: [1037, 9999] }),
      });
    })`, { filename: 'leaf-goldens-binding.js', owner: 'harness' })(engine.lcid);
    assert.deepStrictEqual(JSON.parse(unnamed), {
      one: { lcid: 1025, code: 'ar-SA', name: null, rtl: true },
      nulled: { lcid: 1033, code: 'en-US', name: null, rtl: false },
      name: null,
      environment: {
        baseLanguage: { lcid: 1033, code: 'en-US', name: null, rtl: false },
        languages: [{ lcid: 1037, code: 'he-IL', name: null, rtl: true }, { lcid: 9999, code: null, name: null, rtl: null }],
        unmapped: [9999],
        summary: ['1037 he-IL — RTL: Yes', '9999 unknown — RTL: unknown'],
      },
    });
    assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
  });

  // isSafeHttpUrl is the App Spec host's one answer that is a URL parse: in the realm it parses through the host's parseUrl, here a
  // table Node's own URL filled, and answers what the Node binding answers for the same texts — never a `false` for want of a parser.
  test('hosted V8: the App Spec host answers isSafeHttpUrl through its parseUrl port as Node does', () => {
    const texts = ['https://contoso.example/a', 'http://contoso.example', 'javascript:alert(1)', 'not a url', '', 'https://user@contoso.example',
      'HTTPS://X.EXAMPLE', 'ftp://contoso.example', 'https://xn--nxasmq6b.example', 'https://xn--zz.example'];
    const table = {};
    for (const text of texts) {
      try { const u = new URL(text); table[text] = { protocol: u.protocol, hostname: u.hostname }; } catch { table[text] = null; }
    }
    const nodeAnswers = texts.map((text) => host('app-spec').isSafeHttpUrl(text));
    assert.ok(nodeAnswers.includes(true) && nodeAnswers.includes(false), 'the texts must hold both answers');
    const { realm, engine, trespass } = createHostedRealm({ entries: { appSpecHost: 'contract/app-spec-host.js' } });
    const answers = realm.evaluate(`(function (H, json, textsJson) {
      var table = JSON.parse(json);
      var parseUrl = function (text) {
        if (!Object.prototype.hasOwnProperty.call(table, text)) throw new Error('unrecorded URL ' + text);
        if (table[text] === null) throw new TypeError('Invalid URL');
        return table[text];
      };
      var host = H.hostAppSpec({ readPluginVersion: function () { return null; }, parseUrl: parseUrl });
      return JSON.stringify(JSON.parse(textsJson).map(function (text) { return host.isSafeHttpUrl(text); }));
    })`, { filename: 'leaf-goldens-binding.js', owner: 'harness' })(engine.appSpecHost, JSON.stringify(table), JSON.stringify(texts));
    assert.deepStrictEqual(JSON.parse(answers), nodeAnswers);
    assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
  });
}

// The command-state contract and its approvals as the library exports them, with the origin read through `url` (a url port).
function bindCommandState(E, A, url) {
  return Object.assign({}, E, A, {
    canonicalOrigin: (value) => A.canonicalOrigin(value, url),
    commandStateApprovalKey: (fields) => A.commandStateApprovalKey(fields, url),
    commandTablePublishApprovalKey: (fields) => A.commandTablePublishApprovalKey(fields, url),
  });
}
