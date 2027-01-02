'use strict'; // @test area=genpage layer=unit kind=pin
// The pages phase reads each implemented page's source ONCE (setupPageCreation, engine/build/writer/pages-create.js), hashes those bytes and
// checks their text: the hash is what the apply records as the source it sent, and the text is what is written to the page. These pins
// were recorded from the code that read the file with `fs.readFileSync` and hashed it with the library's sha256, before the read and the
// hash went through the writer's `files` and `hash` ports — so the bytes read, their hash, the text kept and the halt for a source that
// is not UTF-8 must stay exactly what they were.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setupPageCreation } = require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { takeWriterPorts } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');

// The smallest pages-phase state the scan reads: one tsx page and nothing deployed (every page is "new", so the scan runs its checks).
function scanOf(bytes, { codeFile = 'p.tsx', ports = takeWriterPorts('test', nodeWriterPorts()) } = {}) {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-scan-'));
  try {
    if (bytes !== null) fs.writeFileSync(path.join(appDir, 'p.tsx'), bytes);
    const pagesRun = {
      spec: { pages: [{ key: 'p', name: 'P', source: { kind: 'tsx', codeFile } }] },
      opts: { appDir },
      runner: { skip() {} },
      appUnique: 'contoso_app',
      resumeIds: new Map(),
      resumeSent: new Map(),
      keyToId: new Map(),
      callInputs: { ports },
    };
    let halt = null;
    try { setupPageCreation(pagesRun); } catch (e) { halt = e; }
    const said = (text) => String(text).split(appDir).join('<appDir>');
    return { halt: halt && { name: halt.name, code: halt.code, message: said(halt.message), reason: halt.reason }, sha: pagesRun.scannedSha && pagesRun.scannedSha.get('p'), text: pagesRun.sourceByKey && pagesRun.sourceByKey.get('p') };
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
}

const PAGE = 'export default function P() { return null; }';

// Valid UTF-8 the decoder must keep byte for byte (bar the one leading BOM): CRLF, a 2-, 3- and 4-byte character, a NUL and a lone CR.
const ODD = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${PAGE}\r\n// é ✓ 𝄞 \u0000 end\r`, 'utf8')]);

test('pin: the scan hashes the raw bytes it read (BOM included) and keeps their text without the BOM', () => {
  const r = scanOf(ODD);
  assert.strictEqual(r.halt, null);
  assert.strictEqual(r.sha, '7c558088facfe69e5d74d94fb48b97f33f7a62908aac1d0ee87b1e9033ceebd4');
  assert.strictEqual(r.text, `${PAGE}\r\n// é ✓ 𝄞 \u0000 end\r`);
});

test('pin: an empty source hashes as the empty message and is kept as empty text', () => {
  const r = scanOf(Buffer.alloc(0));
  assert.strictEqual(r.sha, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.strictEqual(r.text, '');
});

// Each is a byte run a replacing decoder would turn into U+FFFD: the page is stored as UTF-8 text, so the build stops before writing it.
const NOT_UTF8 = {
  'invalid bytes': [0x65, 0xff, 0xfe, 0x66],
  'an encoded surrogate': [0x61, 0xed, 0xa0, 0x80],
  'an overlong slash': [0xc0, 0xaf],
  'a truncated sequence at the end': [0x61, 0xe2, 0x82],
};
for (const [what, bytes] of Object.entries(NOT_UTF8)) {
  test(`pin: a source with ${what} halts pages-source-not-utf8 with the same words, after its hash was taken`, () => {
    const r = scanOf(Buffer.from(bytes));
    assert.deepStrictEqual(r.halt, { name: 'BuildHalt', code: 'pages-source-not-utf8', message: NOT_UTF8_MESSAGE, reason: undefined });
    assert.strictEqual(r.sha, NOT_UTF8_SHA[what]);
    assert.strictEqual(r.text, undefined);
  });
}
const NOT_UTF8_MESSAGE = 'page "P" cannot be deployed: the page source is not valid UTF-8 — a page is stored as UTF-8 text, and sending it with bytes replaced would deploy something other than what was checked. Save the file as UTF-8 and run it again.';
const NOT_UTF8_SHA = {
  'invalid bytes': '3bdd02d9a4cac3a36fed820ff1ee03f955881286ab4487024a32cc3154613aca',
  'an encoded surrogate': '25819b9b43d499092eb2be7b6f27ae28439eee434cea4490191ab4ccb8f3409c',
  'an overlong slash': 'caf573f0daa6960ecb26f8eddbc4e2059277ad5afc6f72ffd59a0ecead602a22',
  'a truncated sequence at the end': 'e4115755b1fbfccd2501725d68fd7fdf75e1acde4e7f10fad048fa149774e975',
};

test('pin: a source the app folder does not hold is refused by the app-source check, not read', () => {
  assert.deepStrictEqual(scanOf(null).halt, { name: 'Error', code: 'APP_SOURCE_PATH', message: 'does not exist or is not a file', reason: 'not-file' });
  assert.deepStrictEqual(scanOf(Buffer.from(PAGE), { codeFile: '../p.tsx' }).halt, { name: 'Error', code: 'APP_SOURCE_PATH', message: 'must be an app-folder-confined relative path (no parent escape, rooted or drive path, or alternate stream)', reason: 'invalid-path' });
});

// The memo of page-source digests (pages-create.js) answers a text from a file read earlier in the run only when that file's bytes are
// exactly the text's UTF-8 — no leading BOM. The BOM is looked for in the bytes the digest and the decoder read, by their intrinsic
// length, not by a `length` property: here the first file is a BOM-prefixed buffer whose own `length` says 1, the second the same text
// with no BOM. Each keeps the digest of its own bytes, the text deployed is the file's with the BOM dropped, and the digest recorded of
// that deployed text is the text's (the BOM-free file's), not the BOM file's.
test('pin: a BOM file whose length property lies does not lend its digest to a BOM-free file of the same text', () => {
  const ports = takeWriterPorts('test', nodeWriterPorts());
  const lying = Object.defineProperty(Buffer.from('\uFEFFexport default 1;'), 'length', { value: 1 });
  const plain = Buffer.from('export default 1;');
  const byName = { 'a.tsx': lying, 'b.tsx': plain };
  const files = { ...ports.files, readBytes: (file) => byName[path.basename(file)] };
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-scan-'));
  try {
    for (const name of Object.keys(byName)) fs.writeFileSync(path.join(appDir, name), 'stand-in');
    const pagesRun = {
      spec: { pages: [{ key: 'a', name: 'A', source: { kind: 'tsx', codeFile: 'a.tsx' } }, { key: 'b', name: 'B', source: { kind: 'tsx', codeFile: 'b.tsx' } }] },
      opts: { appDir },
      runner: { skip() {} },
      appUnique: 'contoso_app',
      resumeIds: new Map(),
      resumeSent: new Map(),
      keyToId: new Map(),
      callInputs: { ports: { ...ports, files } },
    };
    setupPageCreation(pagesRun);
    const bom = 'c630593fd94c358ef8555db20e115c963c316ca75c7b0f2ba6139b9a39efa218';
    const text = '56332e0a55734bc2b73df56a2df8635ed5c5b24b6d7a456b41de7cab9a2f3814';
    assert.deepStrictEqual(Object.fromEntries(pagesRun.scannedSha), { a: bom, b: text });
    assert.deepStrictEqual(Object.fromEntries(pagesRun.sourceByKey), { a: 'export default 1;', b: 'export default 1;' });
    assert.strictEqual(pagesRun.sourceDigestOf('export default 1;'), text, 'the digest recorded of the deployed text');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});
// The host's fatal decoder (engine/ports/writer.js `utf8`, optional; on Node TextDecoder's fatal mode) decodes the page's bytes where
// the ports hand one, and stands in only for what it answers: a decoder that answers null for bytes the engine reads, or throws, leaves
// them to the engine's decoder, so the text, the digest and every halt are the ones the scan made without it.
test('the scan decodes through the host decoder the ports hand, and the engine\'s settles anything it does not answer', () => {
  const ports = takeWriterPorts('test', nodeWriterPorts());
  assert.strictEqual(typeof ports.utf8.decodeFatal, 'function', 'the Node composition hands its decoder');
  const without = { ...ports };
  delete without.utf8;
  const seen = [];
  const recording = { ...ports, utf8: { decodeFatal: (bytes) => { seen.push(Buffer.from(bytes)); return ports.utf8.decodeFatal(bytes); } } };
  const blind = { ...ports, utf8: { decodeFatal: () => null } };
  const throwing = { ...ports, utf8: { decodeFatal: () => { throw new Error('no'); } } };
  const wrongType = { ...ports, utf8: { decodeFatal: () => 7 } };
  for (const bytes of [ODD, Buffer.alloc(0), Buffer.from(PAGE), ...Object.values(NOT_UTF8).map((b) => Buffer.from(b))]) {
    const expected = scanOf(bytes, { ports: without });
    seen.length = 0;
    assert.deepStrictEqual(scanOf(bytes, { ports: recording }), expected, 'through the host decoder');
    assert.deepStrictEqual(seen, [bytes], 'the host decoder was handed exactly the bytes read, once');
    for (const other of [blind, throwing, wrongType]) assert.deepStrictEqual(scanOf(bytes, { ports: other }), expected, 'settled by the engine');
  }
});

// The build writer's own create (createPage) hands the page backend no digest: a create hashes its own source, the writer's as any
// other, so the run's page-source digests (kept for the scan and the deployed record) are not taken, the create's arguments hold no
// digest key, the backend reads none from them (a Proxy over them sees every key it reads), and the digest its pending record names
// is that of the source it sends.
test('a writer create hands the backend no digest lookup: the create hashes its own source', async () => {
  const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const { FakeSdk } = require('../helpers/fake-genpage-sdk.js');
  const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-scan-'));
  try {
    fs.writeFileSync(path.join(appDir, 'p.tsx'), PAGE);
    const fake = new FakeSdk();
    const real = makeGenpageSdk('https://contoso.crm.dynamics.com', { sdk: fake });
    const isDigestKey = (key) => /digest/i.test(typeof key === 'symbol' ? String(key.description) : key);
    const reads = [];
    const ownKeys = [];
    const heard = [];
    const counted = (args) => {
      ownKeys.push(...Reflect.ownKeys(args).filter(isDigestKey).map(String));
      const beforeSend = args.beforeSend;
      return new Proxy({ ...args, beforeSend: async (id, sent) => { heard.push(sent.sourceSha256); return beforeSend(id, sent); } }, {
        get(target, key, receiver) {
          if (isDigestKey(key)) reads.push(String(key));
          return Reflect.get(target, key, receiver);
        },
        has(target, key) {
          if (isDigestKey(key)) reads.push(`in ${String(key)}`);
          return Reflect.has(target, key);
        },
      });
    };
    const pagesRun = {
      spec: { pages: [{ key: 'p', name: 'P', source: { kind: 'tsx', codeFile: 'p.tsx' } }] },
      opts: { appDir },
      runner: { skip() {} },
      appUnique: 'contoso_app',
      resumeIds: new Map(),
      resumeSent: new Map(),
      keyToId: new Map(),
      callInputs: { ports: takeWriterPorts('test', nodeWriterPorts()) },
      genpage: { create: (args) => real.create(counted(args)) },
    };
    setupPageCreation(pagesRun);
    const lookup = pagesRun.sourceDigestOf;
    let taken = 0;
    const calls = [];
    Object.defineProperty(pagesRun, 'sourceDigestOf', {
      get() {
        taken += 1;
        return function recorded(text) { calls.push({ text, receiver: this }); return lookup(text); };
      },
    });
    const result = await pagesRun.createPage(pagesRun.spec.pages[0], { name: 'P', source: PAGE });
    assert.ok(result.pageId);
    assert.strictEqual(fake.count('createArtifact'), 1);
    assert.strictEqual(taken, 0, 'the run\'s lookup was not taken');
    assert.deepStrictEqual(calls, [], 'nor called');
    assert.deepStrictEqual(ownKeys, [], 'the create\'s arguments hold no digest key');
    assert.deepStrictEqual(reads, [], 'and the backend reads none');
    assert.deepStrictEqual(heard, [sha256(PAGE)], 'the pending record names the digest of the source sent');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('the writer ports: the host decoder is taken only when whole, and never refused', () => {
  const ports = nodeWriterPorts();
  const { utf8, ...rest } = ports;
  assert.strictEqual(takeWriterPorts('test', rest).utf8, undefined, 'none handed');
  assert.strictEqual(takeWriterPorts('test', { ...rest, utf8: { decodeFatal: 'no' } }).utf8, undefined, 'not a function');
  assert.strictEqual(takeWriterPorts('test', { ...rest, utf8: null }).utf8, undefined, 'null');
  const taken = takeWriterPorts('test', ports);
  assert.ok(Object.isFrozen(taken.utf8) && taken.utf8.decodeFatal(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61)) === 'a', 'taken, frozen and bound');
  assert.strictEqual(takeWriterPorts('test', taken).utf8.decodeFatal(Uint8Array.of(0xff)), null, 'a set taken before carries it on');
  void utf8;
});
