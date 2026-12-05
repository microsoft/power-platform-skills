'use strict'; // @test area=genpage layer=unit kind=behaviour
// The vendored compiler's identity (compiler-identity): what a turn is bound to, read from the committed provenance files through the
// host's reader. Pinned here on golden answers taken from the code before it was split, on Node and in a V8 realm with nothing of
// Node; and its three ports — the provenance reader, the SDK files' keys in that provenance (named by the host, never by the engine)
// and the `url` port the turn request is normalized through — are refused at entry, by name and with nothing read, when a host hands
// in none of them.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createBareRealm, moduleTexts } = require('./helpers/bare-commonjs.js');
const { nodePorts } = require('../host/node/ports.js');
const engine = require('../../engine/features/pages/compiler-identity.js');
const lib = require('../host/genpage-compiler-identity.js');

const ENGINE = 'engine/features/pages/compiler-identity.js';
const ENV = 'https://contoso.crm.dynamics.com';

// The answers, for a reader over in-memory provenance. Self-contained: it is also evaluated inside the bare realm.
function identityVectors(vendoredCompiler, retiredCompilerRecord, ENV) {
  const H = (c) => c.repeat(64);
  const files = (over) => ({
    'typescript/PROVENANCE.json': { version: '5.8.3', minified: { sha256: H('b') } },
    'PROVENANCE.v2.json': { files: { 'cds-maker-sdk.v2.core.cjs': { sha256: H('c') }, 'cds-maker-sdk.v2.node.cjs': { sha256: H('d') } } },
    'PROVENANCE.json': { bundleSha256: H('a') },
    ...over,
  });
  const out = [];
  const run = (label, over, act) => {
    const reads = [];
    const all = files(over);
    const compiler = vendoredCompiler((file) => {
      reads.push(file);
      if (!(file in all) || all[file] === undefined) throw new Error(`no ${file}`);
      return all[file];
    });
    let answer;
    try { answer = act(compiler); } catch (e) { answer = { threw: String(e && e.message) }; }
    out.push({ label, answer, reads });
  };
  const request = { operation: 'update', environment: ENV, args: { source: 'export default function Page() { return null; }\n' } };
  run('bundled', {}, (c) => [c.bundledCompilerIdentity(), c.bundledCompilerIdentity() === c.bundledCompilerIdentity()]);
  run('bundled, no adapter hash', { 'PROVENANCE.v2.json': { files: { 'cds-maker-sdk.v2.core.cjs': { sha256: H('c') } } } }, (c) => c.bundledCompilerIdentity());
  run('bundled, no compiler hash', { 'typescript/PROVENANCE.json': { version: '5.8.3' } }, (c) => c.bundledCompilerIdentity());
  run('retired, other request', {}, (c) => [c.boundByRetiredSdk({ requestSha256: H('0') }, request), c.boundByRetiredSdk({ requestSha256: H('0') }, request)]);
  run('retired, no v1 provenance', { 'PROVENANCE.json': undefined }, (c) => c.boundByRetiredSdk({ requestSha256: H('0') }, request));
  run('retired, bad request', {}, (c) => c.boundByRetiredSdk({ requestSha256: H('0') }, { operation: 'nonsense' }));
  const record = retiredCompilerRecord('6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63');
  out.push({ label: 'retired record', answer: { name: record && record.name, message: record && record.message, code: record && record.code, keys: Object.keys(record || {}).sort() } });
  return JSON.stringify(out);
}

// Taken from scripts/host/genpage-compiler-identity.js before the split (`node -e` over identityVectors).
const GOLDEN = require('./fixtures/compiler-identity-goldens.json');

test('compiler identity: the library answers as it did before the split', () => {
  assert.deepStrictEqual(JSON.parse(identityVectors(lib.vendoredCompiler, lib.retiredCompilerRecord, ENV)), GOLDEN);
});

test('compiler identity: a request bound under the retired SDK is told from one that was not', () => {
  const { normalizeTurnRequest } = require('../host/page-turn-intent.js');
  const files = {
    'typescript/PROVENANCE.json': { version: '5.8.3', minified: { sha256: 'b'.repeat(64) } },
    'PROVENANCE.json': { bundleSha256: 'a'.repeat(64) },
  };
  const request = { operation: 'update', environment: ENV, args: { source: 'x\n' } };
  const identity = { kind: 'bundled', sdkBundleSha256: 'a'.repeat(64), typescriptVersion: '5.8.3', typescriptSha256: 'b'.repeat(64) };
  const held = { requestSha256: normalizeTurnRequest({ ...request, compilerIdentity: identity }).requestSha256 };
  for (const compiler of [lib.vendoredCompiler((f) => files[f]), engine.vendoredCompiler({ readVendorJson: (f) => files[f], sdkProvenanceKeys: lib.SDK_PROVENANCE_KEYS, url: nodePorts().url })]) {
    assert.equal(compiler.boundByRetiredSdk(held, request), true);
    assert.equal(compiler.boundByRetiredSdk({ requestSha256: 'f'.repeat(64) }, request), false);
  }
});

test('compiler identity: the engine half answers the goldens on Node and in a V8 realm with nothing of Node', () => {
  const url = nodePorts().url;
  const bind = (half) => (readVendorJson) => half.vendoredCompiler({ readVendorJson, sdkProvenanceKeys: lib.SDK_PROVENANCE_KEYS, url });
  assert.deepStrictEqual(JSON.parse(identityVectors(bind(engine), engine.retiredCompilerRecord, ENV)), GOLDEN);
  const realm = createBareRealm({ texts: moduleTexts([ENGINE]) });
  const bare = realm.require(ENGINE);
  // The engine has no URL parser by design (engine/support/url-facts.js): the host supplies the `url` port, here Node's, which
  // answers plain data.
  const vectors = realm.run(`(${identityVectors})`);
  const binder = realm.run('(half, url, sdkProvenanceKeys) => (readVendorJson) => half.vendoredCompiler({ readVendorJson, sdkProvenanceKeys, url })');
  assert.deepStrictEqual(JSON.parse(vectors(binder(bare, url, { ...lib.SDK_PROVENANCE_KEYS }), bare.retiredCompilerRecord, ENV)), GOLDEN);
  assert.deepStrictEqual([...realm.refused], []);
  assert.deepStrictEqual(realm.injected, []);
});

test('compiler identity: a host that hands in no provenance reader, SDK provenance keys or url port is refused by name, and nothing is read', () => {
  const reads = [];
  const readVendorJson = (file) => { reads.push(file); return {}; };
  const url = nodePorts().url;
  const sdkProvenanceKeys = lib.SDK_PROVENANCE_KEYS;
  for (const [ports, missing] of [
    [undefined, ['readVendorJson', 'sdkProvenanceKeys', 'url.parse']],
    [{ sdkProvenanceKeys, url }, ['readVendorJson']],
    [{ readVendorJson, url }, ['sdkProvenanceKeys']],
    [{ readVendorJson, sdkProvenanceKeys: {}, url }, ['sdkProvenanceKeys.core', 'sdkProvenanceKeys.node']],
    [{ readVendorJson, sdkProvenanceKeys: { core: sdkProvenanceKeys.core, node: '' }, url }, ['sdkProvenanceKeys.node']],
    [{ readVendorJson, sdkProvenanceKeys }, ['url.parse']],
    [{ readVendorJson, sdkProvenanceKeys, url: {} }, ['url.parse']],
  ]) {
    assert.throws(() => engine.vendoredCompiler(ports), (error) => error instanceof TypeError && error.code === 'PORT_MISSING'
      && JSON.stringify(error.ports) === JSON.stringify(missing) && error.message.startsWith('compiler-identity vendoredCompiler:'), JSON.stringify(missing));
  }
  assert.deepEqual(reads, []);
});
