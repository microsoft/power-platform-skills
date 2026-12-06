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
const { setupPageCreation } = require('../../../../../plugins/model-apps/engine/build/writer/pages-create.js');
const { nodeWriterPorts } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { takeWriterPorts } = require('../../../../../plugins/model-apps/engine/ports/writer.js');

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
