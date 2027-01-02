'use strict'; // @test area=genpage layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The vendored compiler's identity (compiler-identity): what a turn is bound to, read from the committed provenance files through the
// host's reader. Pinned here on golden answers taken from the code before it was split, on Node and in a V8 realm with nothing of
// Node; and its three ports — the provenance reader, the SDK files' keys in that provenance (named by the host, never by the engine)
// and the `url` port the turn request is normalized through — are refused at entry, by name and with nothing read, when a host hands
// in none of them.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createBareRealm, moduleTexts } = require('../helpers/bare-commonjs.js');
const { LABEL_KEY, SHIPPED_IDENTITY } = require('../helpers/shipped-compiler-identity.js');
const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
const engine = require('../../../../../../plugins/model-apps/engine/features/pages/compiler-identity.js');
const lib = require('../../../../../../plugins/model-apps/scripts/host/genpage-compiler-identity.js');

const ENGINE = 'engine/features/pages/compiler-identity.js';
const ENV = 'https://contoso.crm.dynamics.com';

// The answers, for a reader over in-memory provenance. Self-contained: it is also evaluated inside the bare realm.
function identityVectors(vendoredCompiler, retiredCompilerRecord, ENV) {
  const H = (c) => c.repeat(64);
  const files = (over) => ({
    'typescript/PROVENANCE.json': { version: '5.8.3', minified: { sha256: H('b') } },
    'cds-maker-sdk.provenance.json': { files: { 'cds-maker-sdk.core.cjs': { sha256: H('c') }, 'cds-maker-sdk.node.cjs': { sha256: H('d') } } },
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
  run('bundled, no adapter hash', { 'cds-maker-sdk.provenance.json': { files: { 'cds-maker-sdk.core.cjs': { sha256: H('c') } } } }, (c) => c.bundledCompilerIdentity());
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
// compared under its current name. The identity a new turn binds has since lost its runtime label (LABEL_KEY: one SDK, so the label
// told nothing; a turn paused under a build that gave it is matched through that build's alias, below), so the recorded 'bundled'
// identity is compared without it. Every other answer and read is compared as recorded.
const RECORDED = require('../fixtures/compiler-identity-goldens.json');
const RETIRED_CASES = ['retired, no v1 provenance'];
const RENAMED_READS = { 'PROVENANCE.v2.json': 'cds-maker-sdk.provenance.json' };
const DROPPED_FIELDS = { bundled: (answer) => [(({ [LABEL_KEY]: label, ...identity }) => identity)(answer[0]), ...answer.slice(1)] };
const GOLDEN = RECORDED.filter((entry) => !RETIRED_CASES.includes(entry.label))
  .map((entry) => (entry.reads
    ? { ...entry, reads: entry.reads.filter((file) => file !== 'PROVENANCE.json').map((file) => RENAMED_READS[file] || file) }
    : entry))
  .map((entry) => (DROPPED_FIELDS[entry.label] ? { ...entry, answer: DROPPED_FIELDS[entry.label](entry.answer) } : entry));
// The retired single-file bundle's sha256 as its provenance recorded it (SDK commit 0eef55f8c2d0) — what a turn bound under it names.
const RETIRED_BUNDLE_SHA256 = '3c1a945c4fab39f794a14ca4a6331c045ceda8dcf2eb733ff1de9fe9e5b6da22';

test('compiler identity: the recording the goldens are taken from holds the retired case and the reads taken out', () => {
  assert.deepEqual(RECORDED.filter((entry) => RETIRED_CASES.includes(entry.label)).map((entry) => [entry.answer, entry.reads]), [[false, ['PROVENANCE.json']]]);
  assert.equal(RECORDED.length, GOLDEN.length + RETIRED_CASES.length);
  assert.ok(GOLDEN.some((entry) => entry.label === 'retired, other request' && entry.reads.length === 1), 'a retired case still reads the compiler provenance');
  // The recording's identity carries the runtime label; the golden is that identity without it, and nothing else.
  const recorded = RECORDED.find((entry) => entry.label === 'bundled').answer[0];
  assert.equal(recorded[LABEL_KEY], SHIPPED_IDENTITY[LABEL_KEY]);
  assert.deepEqual({ ...GOLDEN.find((entry) => entry.label === 'bundled').answer[0], [LABEL_KEY]: recorded[LABEL_KEY] }, recorded);
});

test('compiler identity: the library answers as it did before the split', () => {
  assert.deepStrictEqual(JSON.parse(identityVectors(lib.vendoredCompiler, lib.retiredCompilerRecord, ENV)), GOLDEN);
});

test('compiler identity: a record bound under an earlier build of the SDK core is resumed under an equivalent alias, refused under any other, and not recognised otherwise', () => {
  const { normalizeTurnRequest } = require('../../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const H = (c) => c.repeat(64);
  const ts = { version: '5.8.3', minified: { sha256: H('b') } };
  const turnId = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
  const request = { operation: 'update', environment: ENV, args: { source: 'x\n' } };
  // An earlier build's identity as its turns stored it: with a runtime label, or (a build after the label was dropped) without one.
  const identity = (core, label = SHIPPED_IDENTITY[LABEL_KEY]) => ({ kind: 'bundled', ...(label === null ? {} : { [LABEL_KEY]: label }), sdkCoreSha256: H(core), sdkNodeSha256: H('d'), typescriptVersion: '5.8.3', typescriptSha256: H('b') });
  const boundUnder = (core, label) => ({ turnId, requestSha256: normalizeTurnRequest({ ...request, compilerIdentity: identity(core, label) }).requestSha256 });
  const alias = (core, compileEquivalent, label) => ({ identity: identity(core, label), compileEquivalent, evidence: { prior: {}, current: {} } });
  const compilerOver = (identityAliases) => {
    const files = { 'typescript/PROVENANCE.json': ts, 'cds-maker-sdk.provenance.json': { files: { 'cds-maker-sdk.core.cjs': { sha256: H('c') }, 'cds-maker-sdk.node.cjs': { sha256: H('d') } }, identityAliases } };
    return engine.vendoredCompiler({ readVendorJson: (f) => files[f], sdkProvenanceKeys: lib.SDK_PROVENANCE_KEYS, url: nodePorts().url });
  };
  const listed = [{ sdkCoreSha256: 'not a hash' }, null, alias('1', false), alias('2', true), alias('4', true, null)];
  const compiler = compilerOver(listed);
  // Not equivalent: refused with the advice to look first, never as another request.
  const refused = compiler.boundByPriorBuild(boundUnder('1'), request);
  assert.equal(refused.equivalent, false);
  assert.equal(refused.refusal.code, 'GENPAGE_TURN_STATE_INCOMPLETE');
  assert.equal(refused.refusal.turnId, turnId);
  assert.match(refused.refusal.message, /inspect the saved page and the app's navigation.*new approved edit with a new turn ID.*Do not resend the paused request/);
  assert.match(refused.refusal.message, /earlier build of the SDK core/);
  // Equivalent: the request as that build bound it, so the record (and the intent it gave) is the one the turn goes on under.
  const resumed = compiler.boundByPriorBuild(boundUnder('2'), request);
  assert.deepStrictEqual(resumed, { equivalent: true, request: normalizeTurnRequest({ ...request, compilerIdentity: identity('2') }) });
  // The identity is hashed as stored: a build that gave no runtime label is matched without one, and one that did only with its own.
  assert.deepStrictEqual(compiler.boundByPriorBuild(boundUnder('4', null), request), { equivalent: true, request: normalizeTurnRequest({ ...request, compilerIdentity: identity('4', null) }) });
  assert.equal(compiler.boundByPriorBuild(boundUnder('2', null), request), null);
  assert.equal(compiler.boundByPriorBuild(boundUnder('2', 'other'), request), null);
  // Controls: the present build, a build nobody listed, an entry that is not an identity, another request, and no list at all are not recognised.
  assert.equal(compiler.boundByPriorBuild(boundUnder('c'), request), null);
  assert.equal(compiler.boundByPriorBuild(boundUnder('3'), request), null);
  assert.equal(compiler.boundByPriorBuild(boundUnder('1'), { ...request, args: { source: 'y\n' } }), null);
  assert.equal(compilerOver(undefined).boundByPriorBuild(boundUnder('1'), request), null);
  assert.equal(compilerOver([{ ...alias('1', false), identity: { ...identity('1'), typescriptSha256: 'b' } }]).boundByPriorBuild(boundUnder('1'), request), null);
  // An identity with a field no turn ever stored, or of another kind, could match nothing a turn was bound under: not recognised.
  assert.equal(compilerOver([{ ...alias('1', false), identity: { ...identity('1'), extra: 'x' } }]).boundByPriorBuild(boundUnder('1'), request), null);
  assert.equal(compilerOver([{ ...alias('1', false), identity: { ...identity('1'), kind: 'lent' } }]).boundByPriorBuild(boundUnder('1'), request), null);
  // The flat shape (the identity's hashes at the top, `equivalent`) is not an alias of this build's provenance: not recognised.
  assert.equal(compilerOver([{ sdkCoreSha256: H('2'), sdkNodeSha256: H('d'), typescriptVersion: '5.8.3', typescriptSha256: H('b'), equivalent: true }]).boundByPriorBuild(boundUnder('2'), request), null);
  // An alias that says only `compileEquivalent: "true"` is not one: only the boolean resumes.
  assert.equal(compilerOver([{ ...alias('2', 'true') }]).boundByPriorBuild(boundUnder('2'), request).equivalent, false);
});

test('compiler identity: the committed provenance names the shipped build\'s whole identity, a new turn binds one without a runtime label, and a turn the shipped build bound is refused as not equivalent', () => {
  const { normalizeTurnRequest } = require('../../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const fs = require('node:fs');
  const path = require('node:path');
  const vendor = path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'scripts', 'vendor');
  const provenance = JSON.parse(fs.readFileSync(path.join(vendor, 'cds-maker-sdk.provenance.json'), 'utf8'));
  // The released build of the fixtures is listed once (scripts/_vendor-build/shipped-builds.json), with the identity its turns stored.
  const released = provenance.identityAliases.filter((a) => require('node:util').isDeepStrictEqual(a.identity, SHIPPED_IDENTITY));
  assert.equal(released.length, 1);
  const compiler = lib.vendoredCompiler((f) => JSON.parse(fs.readFileSync(path.join(vendor, ...f.split('/')), 'utf8')));
  const present = compiler.bundledCompilerIdentity();
  assert.deepStrictEqual(Object.keys(present).sort(), ['kind', 'sdkCoreSha256', 'sdkNodeSha256', 'typescriptSha256', 'typescriptVersion']);
  const request = { operation: 'create', environment: ENV, args: { source: 'x\n', name: 'Probe' } };
  const held = { turnId: '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63', requestSha256: normalizeTurnRequest({ ...request, compilerIdentity: SHIPPED_IDENTITY }).requestSha256 };
  // A turn it bound resumes when its verdict is equivalent, and is refused when it is not; the verdict is the alias's own.
  const bound = compiler.boundByPriorBuild(held, request);
  if (released[0].compileEquivalent === true) assert.deepStrictEqual([bound.equivalent, bound.request.requestSha256], [true, held.requestSha256]);
  else assert.equal(bound.refusal.code, 'GENPAGE_TURN_STATE_INCOMPLETE');
  // Control: the shipped hashes without its runtime label are not what its turns stored.
  const { [LABEL_KEY]: label, ...unlabelled } = SHIPPED_IDENTITY;
  assert.equal(compiler.boundByPriorBuild({ ...held, requestSha256: normalizeTurnRequest({ ...request, compilerIdentity: unlabelled }).requestSha256 }, request), null);
});

test('compiler identity: a request bound under the retired SDK is told from one that was not', () => {
  const { normalizeTurnRequest } = require('../../../../../../plugins/model-apps/scripts/host/page-turn-intent.js');
  const files = {
    'typescript/PROVENANCE.json': { version: '5.8.3', minified: { sha256: 'b'.repeat(64) } },
  };
  const request = { operation: 'update', environment: ENV, args: { source: 'x\n' } };
  const boundUnder = (sdkBundleSha256) => ({ requestSha256: normalizeTurnRequest({ ...request, compilerIdentity: { kind: 'bundled', sdkBundleSha256, typescriptVersion: '5.8.3', typescriptSha256: 'b'.repeat(64) } }).requestSha256 });
  const held = boundUnder(RETIRED_BUNDLE_SHA256);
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
