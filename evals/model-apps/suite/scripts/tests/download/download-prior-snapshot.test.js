'use strict'; // @test area=download layer=unit kind=behaviour
// The earlier app-spec.json read through the host's `sources` port (engine/read/prior-snapshot.js): one confined capture, the
// prior-data readers over it, the pin it gives, and the approved difference for a linked spec — nothing is read through it,
// nothing is preserved from it, and ONE structured fact says so, right after the page-keys warning. The negative control: an
// ordinary earlier spec gives exactly what the command line's readers over the file give.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { pagesApp, swapGenpage } = require('../helpers/page-swap.js');
const { traceDownload, withHiddenTable, keyedSpec, SCENARIOS, SWAP_A, SWAP_B } = require('../helpers/download-trace.js');
const { readModelApp, specFileReaders, priorSpecReaders, loadPageParser, nodeReadServices } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { takeSources } = require('../../../../../../plugins/model-apps/engine/ports/sources.js');
const { createNodeSources } = require('../../../../../../plugins/model-apps/scripts/host/node/sources.js');
const { utf8Port } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/utf8.js');
const {
  capturePriorSpec, priorSnapshotReaders, priorPinnedLanguageCode, PRIOR_SPEC_UNSAFE_NOT_PRESERVED,
} = require('../../../../../../plugins/model-apps/engine/read/prior-snapshot.js');

const services = nodeReadServices();
const FACT = { code: PRIOR_SPEC_UNSAFE_NOT_PRESERVED, notPreserved: ['languageCode', 'minimumPluginVersion'] };
const KEYED = keyedSpec([{ key: 'alpha', pageId: SWAP_A }, { key: 'beta', pageId: SWAP_B }]);
const taken = (port) => takeSources(port).port;
const memorySources = (form, table) => {
  const host = createMemoryHost({ sources: { form, files: table.files || {}, problems: table.problems || [] } });
  return { host, sources: taken(host.ports.sources) };
};

test('a capture of the earlier spec answers its state in either form, and a handle is released on every exit', async () => {
  for (const form of ['files', 'handle']) {
    const cases = [
      [{}, { state: 'absent' }],
      [{ files: { 'app-spec.json': KEYED } }, { state: 'present', text: KEYED }],
      [{ problems: [{ path: 'app-spec.json', kind: 'unsafe' }] }, { state: 'unsafe', kind: 'unsafe' }],
      [{ problems: [{ path: 'app-spec.json', kind: 'not-a-file' }] }, { state: 'problem', kind: 'not-a-file' }],
    ];
    for (const [table, want] of cases) {
      const { host, sources } = memorySources(form, table);
      const capture = await capturePriorSpec(sources);
      const seen = { state: capture.state, ...(capture.kind ? { kind: capture.kind } : {}), ...(capture.bytes ? { text: Buffer.from(capture.bytes).toString('utf8') } : {}) };
      assert.deepStrictEqual(seen, want, `${form} ${JSON.stringify(table)}`);
      assert.ok(Object.isFrozen(capture));
      host.assertDone();
    }
  }
  const released = [];
  const failing = { form: 'handle', snapshot: async () => ({ kind: 'handle', read: async () => { throw new Error('injected read failure'); }, list: async () => ({ paths: [] }), release: () => { released.push('release'); } }) };
  await assert.rejects(capturePriorSpec(taken(failing)), /injected read failure/);
  assert.deepStrictEqual(released, ['release']);
  const silent = { form: 'files', snapshot: async () => ({ kind: 'files', files: [], problems: [] }) };
  await assert.rejects(capturePriorSpec(taken(silent)), /answered neither the earlier spec nor a problem for it/);
  const misshapen = { form: 'files', snapshot: async () => ({ kind: 'handle', read: async () => ({ problem: 'missing' }), list: async () => ({ paths: [] }), release() {} }) };
  await assert.rejects(capturePriorSpec(taken(misshapen)), /the port contract refuses/);
});

test('the readers over an ordinary capture answer what the readers over its text answer; the pin is what the command line pins', async () => {
  const { sources } = memorySources('files', { files: { 'app-spec.json': KEYED } });
  const capture = await capturePriorSpec(sources);
  const readers = priorSnapshotReaders(capture);
  const held = priorSpecReaders(KEYED);
  assert.deepStrictEqual(readers.pageKeys('test_pages', { livePageIds: [SWAP_A, SWAP_B] }), held.pageKeys('test_pages', { livePageIds: [SWAP_A, SWAP_B] }));
  assert.strictEqual(readers.exists(), true);
  assert.strictEqual(readers.text(), KEYED);
  assert.strictEqual(readers.withheld(), null);
  assert.strictEqual(priorPinnedLanguageCode(capture), 1031);
  // A leading byte order mark is kept, as fs.readFileSync(path, 'utf8') keeps it: the pin probe's JSON.parse then pins nothing.
  const marked = await capturePriorSpec(memorySources('files', { files: { 'app-spec.json': `\uFEFF${KEYED}` } }).sources);
  assert.strictEqual(priorSnapshotReaders(marked).text(), `\uFEFF${KEYED}`);
  assert.strictEqual(priorPinnedLanguageCode(marked), undefined);
  assert.strictEqual(priorPinnedLanguageCode(await capturePriorSpec(memorySources('files', { files: { 'app-spec.json': '{ "app": ' } }).sources)), undefined);
});

test('the readers over an unsafe capture read nothing, keep no page key, pin nothing, and give the fact once', async () => {
  const capture = await capturePriorSpec(memorySources('handle', { problems: [{ path: 'app-spec.json', kind: 'unsafe' }] }).sources);
  const readers = priorSnapshotReaders(capture);
  const keys = readers.pageKeys('test_pages', { livePageIds: [SWAP_A] });
  assert.strictEqual(keys.problem, 'it is not a regular file with one name (unsafe)');
  assert.strictEqual(keys.keys.size, 0);
  assert.strictEqual(readers.exists(), false);
  assert.strictEqual(priorPinnedLanguageCode(capture), undefined);
  const fact = readers.withheld();
  assert.deepStrictEqual(fact, FACT);
  assert.ok(Object.isFrozen(fact) && Object.isFrozen(fact.notPreserved));
  assert.strictEqual(readers.withheld(), null, 'once');
  // An unreadable spec of another kind is said to be unreadable where it is read, as the file's readers say it; no fact.
  const denied = priorSnapshotReaders(await capturePriorSpec(memorySources('files', { problems: [{ path: 'app-spec.json', kind: 'denied' }] }).sources));
  assert.strictEqual(denied.pageKeys('test_pages').problem, 'denied');
  assert.strictEqual(denied.exists(), true);
  assert.throws(() => denied.text(), (error) => error.code === 'denied');
  assert.strictEqual(denied.withheld(), null);
});

test('the Node sources answer a symbolic link and a hard link at app-spec.json unsafe, and an ordinary file present', async (t) => {
  const dir = makeTempDir('dl-prior-snapshot-');
  const elsewhere = path.join(makeTempDir('dl-prior-elsewhere-'), 'spec.json');
  fs.writeFileSync(elsewhere, KEYED);
  const specPath = path.join(dir, 'app-spec.json');
  const stateOf = async () => (await capturePriorSpec(taken(createNodeSources({ root: dir }).port))).state;
  assert.strictEqual(await stateOf(), 'absent');
  fs.linkSync(elsewhere, specPath);
  assert.strictEqual(await stateOf(), 'unsafe', 'a hard link');
  fs.rmSync(specPath);
  let symlinked = true;
  try {
    fs.symlinkSync(elsewhere, specPath, 'file');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    symlinked = false;
  }
  if (symlinked) {
    assert.strictEqual(await stateOf(), 'unsafe', 'a symbolic link');
    fs.rmSync(specPath);
  } else {
    t.diagnostic('SKIPPED: this platform does not let an unelevated process create a symbolic link; the hard link above is the case checked');
  }
  fs.copyFileSync(elsewhere, specPath);
  assert.strictEqual(await stateOf(), 'present');
});

test('a capture is the bytes read and nothing more, and each reader set decodes them once, when first asked', async () => {
  // Through the Node sources: the bytes are exactly the file's — their buffer included — and the capture has no key but its own two.
  const dir = makeTempDir('dl-prior-bytes-');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), '{"languageCode":1033}');
  const capture = await capturePriorSpec(taken(createNodeSources({ root: dir }).port));
  assert.deepStrictEqual([capture.bytes.byteLength, capture.bytes.buffer.byteLength], [21, 21]);
  assert.deepStrictEqual(Reflect.ownKeys(capture), ['state', 'bytes']);
  // The pin reads the bytes as they are then; a reader set made afterwards reads them as they are when it is first asked.
  assert.strictEqual(priorPinnedLanguageCode(capture), 1033);
  capture.bytes.set(Buffer.from('2052'), 16);
  assert.strictEqual(JSON.parse(priorSnapshotReaders(capture).text()).languageCode, 2052);
  // A reader set keeps the text it first decoded; another reader set decodes afresh.
  const made = { state: 'present', bytes: new Uint8Array([0x22, 65, 0x22]) };
  const readers = priorSnapshotReaders(made);
  const first = readers.text();
  made.bytes[1] = 66;
  assert.deepStrictEqual([first, readers.text(), priorSnapshotReaders(made).text()], ['"A"', '"A"', '"B"']);
});

test('a host decoder gives the text the engine decodes, and the pin from the readers decodes once for both', () => {
  const { decodeReplace } = utf8Port();
  const { decodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
  // ASCII (read as latin1), a kept byte order mark, other scripts, ill-formed sequences, an empty text, and a view into a larger buffer.
  const pool = Buffer.from('xx{"languageCode":1036}yy');
  const vectors = [Buffer.from('{"languageCode":1033}'), Buffer.from('\uFEFF{"a":"é"}'), Buffer.from('{"a":"日本 😀"}'),
    Uint8Array.from([0x7B, 0xE2, 0x82, 0x41, 0xC0, 0xAF, 0xED, 0xA0, 0x80, 0xF4, 0x90, 0x80, 0x80, 0x80, 0xF0, 0x9F]), new Uint8Array(0),
    new Uint8Array(pool.buffer, pool.byteOffset + 2, pool.length - 4), Buffer.alloc(2 * 1024 * 1024, 0x61),
    // One byte above 0x7F before, inside and after the aligned middle the ASCII scan reads four bytes at a time.
    ...['é' + 'x'.repeat(20), 'x'.repeat(9) + 'é' + 'x'.repeat(9), 'x'.repeat(20) + 'é'].map((text) => Buffer.from(`ab${text}`).subarray(1))];
  for (const bytes of vectors) assert.strictEqual(decodeReplace(bytes), decodeUtf8(bytes, UTF8_MODES.REPLACE), JSON.stringify([...bytes.subarray(0, 24)]));
  const calls = [];
  const counted = (bytes) => { calls.push(bytes.byteLength); return decodeReplace(bytes); };
  const capture = { state: 'present', bytes: vectors[5] };
  const readers = priorSnapshotReaders(capture, { decode: counted });
  assert.strictEqual(priorPinnedLanguageCode(capture, { readers }), 1036);
  assert.strictEqual(readers.text(), '{"languageCode":1036}');
  assert.strictEqual(priorPinnedLanguageCode(capture, { decode: counted }), 1036);
  assert.deepStrictEqual(calls, [21, 21]);
});

test('the host decoder takes every view the engine decoder takes: any offset and length, another realm, a far offset', () => {
  const { decodeReplace } = utf8Port();
  const { decodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
  const vm = require('node:vm');
  const same = (bytes, what) => assert.strictEqual(decodeReplace(bytes), decodeUtf8(bytes, UTF8_MODES.REPLACE), what);
  // Lengths 0-3 at offsets 0-3 of a buffer longer than the view and of one that ends with it: no word lies wholly inside these.
  for (const size of [16, 4, 7]) {
    const pool = new Uint8Array(size).map((_, i) => (i % 3 === 0 ? 0x41 : 0xC3));
    for (let offset = 0; offset <= 3; offset++) {
      for (let length = 0; length <= 3 && offset + length <= size; length++) same(new Uint8Array(pool.buffer, offset, length), `size ${size}, offset ${offset}, length ${length}`);
    }
  }
  // A Uint8Array made in another realm, ASCII and not.
  same(vm.runInNewContext('new Uint8Array([0x7B, 0x41, 0x7D, 0x0A, 0x41])'), 'another realm, ASCII');
  same(vm.runInNewContext('new Uint8Array([0x41, 0xC3, 0xA9, 0xFF, 0x41, 0x41, 0x41, 0x41, 0x41])'), 'another realm, not ASCII');
  // A view far into a large buffer (an offset beyond what a signed 32-bit word holds of a 2 GiB one is out of a test's reach; this
  // one is beyond 16 bits, unaligned, and ends unaligned).
  const far = Buffer.alloc(3 * 65536 + 11, 0x61);
  far[far.length - 2] = 0xE9;
  same(new Uint8Array(far.buffer, far.byteOffset + 2 * 65536 + 1, 65536 + 9), 'a far, unaligned view');
  // The invalid UTF-8 vectors, each at every offset 0-3 into a larger buffer.
  for (const vector of [[0xE2, 0x82, 0x41], [0xC0, 0xAF], [0xED, 0xA0, 0x80], [0xF4, 0x90, 0x80, 0x80], [0xF0, 0x9F], [0xFF], [0x80, 0x41, 0x41, 0x41, 0x41]]) {
    for (let offset = 0; offset <= 3; offset++) {
      const pool = new Uint8Array(offset + vector.length + 5).fill(0x41);
      pool.set(vector, offset);
      same(new Uint8Array(pool.buffer, offset, vector.length), `${JSON.stringify(vector)} at ${offset}`);
    }
  }
  // Not bytes at all is refused, with the code the engine decoder refuses it with.
  const refusal = (decode) => { try { decode([0x41]); } catch (error) { return error.code; } return 'decoded'; };
  assert.strictEqual(refusal(decodeReplace), refusal((bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE)));
  assert.notStrictEqual(refusal(decodeReplace), 'decoded');
});

// One download of the app with pages and a hidden table (so the authored options are read late, and app.tables is written), with
// `prior` as the earlier spec's readers.
async function download(prior, { pages = true } = {}) {
  let result = null;
  const run = async (app, o) => {
    const subject = pages ? app : { ...pagesApp([]), sdk: withHiddenTable(pagesApp([]).sdk), genpage: swapGenpage() };
    result = await readModelApp(subject.sdk, { genpage: subject.genpage, outDir: o, appId: subject.appId, appUnique: subject.appUnique }, { prior, parser: loadPageParser, services });
    return result;
  };
  const traced = await traceDownload(run, 'HELD-OUT-FOLDER', SCENARIOS['options-read-late']);
  assert.strictEqual(traced.outcome, 'ok', traced.outcome);
  return result;
}

test('an ordinary earlier spec through a capture preserves languageCode and the floor exactly as the file does, and reports no fact', async () => {
  const out = makeTempDir('dl-prior-control-');
  fs.writeFileSync(path.join(out, 'app-spec.json'), KEYED);
  const viaFile = await download(specFileReaders(path.join(out, 'app-spec.json')));
  const viaCapture = await download(priorSnapshotReaders(await capturePriorSpec(taken(createNodeSources({ root: out }).port))));
  assert.strictEqual(viaCapture.spec.languageCode, 1031);
  assert.strictEqual(viaCapture.spec.minimumPluginVersion, '9.0.0');
  assert.deepStrictEqual(viaCapture.spec, viaFile.spec);
  assert.deepStrictEqual(viaCapture.warnings, viaFile.warnings);
  assert.ok(viaCapture.warnings.every((w) => typeof w === 'string'));
});

test('a linked earlier spec preserves nothing; the fact comes once, right after the page-keys warning, or at the late read with no pages', async () => {
  const unsafe = async () => priorSnapshotReaders(await capturePriorSpec(memorySources('files', { problems: [{ path: 'app-spec.json', kind: 'unsafe' }] }).sources));
  const none = await download(priorSpecReaders(null));
  const linked = await download(await unsafe());
  assert.strictEqual(linked.spec.languageCode, undefined);
  assert.deepStrictEqual(linked.spec, none.spec, 'exactly as with no earlier spec');
  const at = linked.warnings.findIndex((w) => typeof w !== 'string');
  assert.deepStrictEqual(linked.warnings[at], FACT);
  assert.match(linked.warnings[at - 1], /^WARNING: the app-spec\.json in HELD-OUT-FOLDER could not be read \(it is not a regular file with one name \(unsafe\)\), so the page keys/);
  assert.strictEqual(linked.warnings.filter((w) => typeof w !== 'string').length, 1);
  assert.deepStrictEqual(linked.warnings.filter((w) => typeof w === 'string').slice(1), none.warnings);
  const pageless = await download(await unsafe(), { pages: false });
  const pagelessNone = await download(priorSpecReaders(null), { pages: false });
  assert.deepStrictEqual(pageless.spec, pagelessNone.spec);
  assert.deepStrictEqual(pageless.warnings.filter((w) => typeof w !== 'string'), [FACT]);
  assert.deepStrictEqual(pageless.warnings.filter((w) => typeof w === 'string'), pagelessNone.warnings);
});
