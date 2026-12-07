'use strict'; // @test area=genpage layer=unit kind=behaviour
// The vendored compiler's identity (compiler-identity): what a turn is bound to, read from the committed provenance files through the
// host's reader. Pinned here on golden answers taken from the code before it was split, on Node and in a V8 realm with nothing of
// Node; and its three ports — the provenance reader, the SDK files' keys in that provenance (named by the host, never by the engine)
// and the `url` port the turn request is normalized through — are refused at entry, by name and with nothing read, when a host hands
// in none of them.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createBareRealm, moduleTexts } = require('./helpers/bare-commonjs.js');
const { nodePorts } = require('../../../../../plugins/model-apps/scripts/host/node/ports.js');
const engine = require('../../../../../plugins/model-apps/engine/features/pages/compiler-identity.js');
const lib = require('../../../../../plugins/model-apps/scripts/host/genpage-compiler-identity.js');

const ENGINE = 'engine/features/pages/compiler-identity.js';
const ENV = 'https://contoso.crm.dynamics.com';

// The answers, for a reader over in-memory provenance. Self-contained: it is also evaluated inside the bare realm.
function identityVectors(vendoredCompiler, retiredCompilerRecord, ENV) {
  const H = (c) => c.repeat(64);
  const files = (over) => ({
    'typescript/PROVENANCE.json': { version: '5.8.3', minified: { sha256: H('b') } },
    'cds-maker-sdk.provenance.json': { files: { 'cds-maker-sdk.v2.core.cjs': { sha256: H('c') }, 'cds-maker-sdk.node.cjs': { sha256: H('d') } } },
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
  run('bundled, no adapter hash', { 'cds-maker-sdk.provenance.json': { files: { 'cds-maker-sdk.v2.core.cjs': { sha256: H('c') } } } }, (c) => c.bundledCompilerIdentity());
  run('bundled, no compiler hash', { 'typescript/PROVENANCE.json': { version: '5.8.3' } }, (c) => c.bundledCompilerIdentity());
  run('retired, other request', {}, (c) => [c.boundByRetiredSdk({ requestSha256: H('0') }, request), c.boundByRetiredSdk({ requestSha256: H('0') }, request)]);
  run('retired, bad request', {}, (c) => c.boundByRetiredSdk({ requestSha256: H('0') }, { operation: 'nonsense' }));
  const record = retiredCompilerRecord('6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63');
  out.push({ label: 'retired record', answer: { name: record && record.name, message: record && record.message, code: record && record.code, keys: Object.keys(record || {}).sort() } });
  return JSON.stringify(out);
}

// Taken from scripts/host/genpage-compiler-identity.js before the split (`node -e` over identityVectors), and kept as it was taken. Since
// then the retired v1 bundle's provenance is no longer committed: its hash is a literal of the engine, so nothing reads
// 'PROVENANCE.json' any more, and the case of that file missing cannot arise. GOLDEN is the recording with exactly that taken out:
// the read dropped from every case, and the one case retired. The SDK's provenance file has also been renamed since (it was
// 'PROVENANCE.v2.json'; the file's content is unchanged but for the names of the files it lists), so a recorded read of it is
// compared under its current name. Every other answer and read is compared as recorded.
const RECORDED = require('./fixtures/compiler-identity-goldens.json');
const RETIRED_CASES = ['retired, no v1 provenance'];
const RENAMED_READS = { 'PROVENANCE.v2.json': 'cds-maker-sdk.provenance.json' };
const GOLDEN = RECORDED.filter((entry) => !RETIRED_CASES.includes(entry.label))
  .map((entry) => (entry.reads
    ? { ...entry, reads: entry.reads.filter((file) => file !== 'PROVENANCE.json').map((file) => RENAMED_READS[file] || file) }
    : entry));
// The retired v1 bundle's sha256 as its provenance recorded it (SDK commit 0eef55f8c2d0) — what a turn bound under it names.
const RETIRED_V1_SHA256 = '3c1a945c4fab39f794a14ca4a6331c045ceda8dcf2eb733ff1de9fe9e5b6da22';

test('compiler identity: the recording the goldens are taken from holds the retired case and the reads taken out', () => {
  assert.deepEqual(RECORDED.filter((entry) => RETIRED_CASES.includes(entry.label)).map((entry) => [entry.answer, entry.reads]), [[false, ['PROVENANCE.json']]]);
  assert.equal(RECORDED.length, GOLDEN.length + RETIRED_CASES.length);
  assert.ok(GOLDEN.some((entry) => entry.label === 'retired, other request' && entry.reads.length === 1), 'a retired case still reads the compiler provenance');
});

test('compiler identity: the library answers as it did before the split', () => {
  assert.deepStrictEqual(JSON.parse(identityVectors(lib.vendoredCompiler, lib.retiredCompilerRecord, ENV)), GOLDEN);
});

test('compiler identity: a request bound under the retired SDK is told from one that was not', () => {
  const { normalizeTurnRequest } = require('../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const files = {
    'typescript/PROVENANCE.json': { version: '5.8.3', minified: { sha256: 'b'.repeat(64) } },
  };
  const request = { operation: 'update', environment: ENV, args: { source: 'x\n' } };
  const boundUnder = (sdkBundleSha256) => ({ requestSha256: normalizeTurnRequest({ ...request, compilerIdentity: { kind: 'bundled', sdkBundleSha256, typescriptVersion: '5.8.3', typescriptSha256: 'b'.repeat(64) } }).requestSha256 });
  const held = boundUnder(RETIRED_V1_SHA256);
  for (const compiler of [lib.vendoredCompiler((f) => files[f]), engine.vendoredCompiler({ readVendorJson: (f) => files[f], sdkProvenanceKeys: lib.SDK_PROVENANCE_KEYS, url: nodePorts().url })]) {
    assert.equal(compiler.boundByRetiredSdk(held, request), true);
    assert.equal(compiler.boundByRetiredSdk({ requestSha256: 'f'.repeat(64) }, request), false);
    // Control: a turn bound under another bundle hash is not taken for one bound under the retired bundle.
    assert.equal(compiler.boundByRetiredSdk(boundUnder('a'.repeat(64)), request), false);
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
