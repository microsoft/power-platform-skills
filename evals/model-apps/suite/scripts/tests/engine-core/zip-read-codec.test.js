'use strict'; // @test area=engine-core layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The archive reader through its codec port (engine/codec/zip-read.js): the pure inflate of engine/codec/inflate.js answers
// every archive exactly as Node's zlib does — the same bytes, the same refusal in the same words — in Node, and in a bare
// JavaScript context with no Node built-ins (the host the engine must also run on). Three bodies of archives:
//   - the corpus of tests/helpers/archive-corpus.js, against the answers recorded in golden/zip-read-corpus.json from the
//     reader as it was before it took a codec;
//   - every archive the suite's existing archive tests read: those tests are run again with tests/helpers/pure-codec-preload.js,
//     which makes host/zip-read.js inflate with the pure codec, and must pass unchanged; each archive they read is recorded,
//     and read again with zlib and in the bare context, which must answer what the pure codec answered.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { runNestedTestRun } = require('../helpers/nested-test-run.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { corpus, outcomeOf } = require('../helpers/archive-corpus.js');
const { loadBare } = require('../helpers/bare-context.js');
const shim = require('../../../../../../plugins/model-apps/scripts/host/zip-read.js');
const engine = require('../../../../../../plugins/model-apps/engine/codec/zip-read.js');

const ROOT = path.join(PLUGIN_ROOT);
const CODEC_FILES = ['engine/codec/inflate.js', 'engine/codec/zip-read.js'].map((file) => path.join(ROOT, file));
const GOLDEN = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'golden', 'zip-read-corpus.json'), 'utf8'));
const CASES = corpus();

// The pure reader loaded into a fresh context that has only ECMAScript: the archive is copied into that realm's own
// Uint8Array, as a host would hand it over, and the answer copied back out.
function bareReader() {
  const { exports, context } = loadBare({ files: CODEC_FILES, entry: CODEC_FILES[1] });
  const BareBytes = vm.runInContext('Uint8Array', context);
  return (archive, name, limits) => {
    const bytes = new BareBytes(archive.length);
    bytes.set(archive);
    return Uint8Array.from(exports.readZipEntry(bytes, name, limits));
  };
}

const pureShim = (archive, name, limits) => shim.readZipEntry(archive, name, { ...limits, codec: engine.PURE_CODEC });

test('the Node entry with the pure codec answers every archive of the corpus as recorded', () => {
  for (const c of CASES) assert.equal(outcomeOf(pureShim, c), GOLDEN[c.id], c.id);
});

test('the engine reader answers every archive of the corpus as recorded — with its own codec and with zlib', () => {
  for (const c of CASES.filter((x) => !x.nodeOnly)) {
    assert.equal(outcomeOf(engine.readZipEntry, c), GOLDEN[c.id], c.id);
    assert.equal(outcomeOf((a, n, l) => engine.readZipEntry(a, n, { ...l, codec: shim.ZLIB_CODEC }), c), GOLDEN[c.id], c.id);
  }
});

test('in a bare JavaScript context the pure reader answers every archive of the corpus as recorded', () => {
  const read = bareReader();
  for (const c of CASES.filter((x) => !x.nodeOnly)) assert.equal(outcomeOf(read, c), GOLDEN[c.id], c.id);
  // A host has no Buffer: any Uint8Array is an archive to the pure reader (and this one has no end record).
  assert.equal(outcomeOf(read, { archive: new Uint8Array(30), name: 'x' }), 'ZipReadError: the archive has no end-of-central-directory record');
});

test('a codec that throws is a refusal in the reader\u2019s words, and only OUTPUT_LIMIT is read as too large', () => {
  const archive = CASES.find((c) => c.id === 'declared/exact').archive;
  const codec = (err) => ({ inflateRaw: () => { throw err; } });
  const answer = (err) => outcomeOf((a, n) => engine.readZipEntry(a, n, { codec: codec(err) }), { archive, name: 'CrmTranslations.xml' });
  assert.equal(answer(Object.assign(new Error('x'), { code: 'OUTPUT_LIMIT' })), "ZipReadError: the entry 'CrmTranslations.xml' inflates to more than the 3040 bytes the archive says");
  assert.equal(answer(Object.assign(new Error('boom'), { code: 'ERR_BUFFER_TOO_LARGE' })), "ZipReadError: the entry 'CrmTranslations.xml' did not inflate (boom)");
  assert.equal(answer('a string'), "ZipReadError: the entry 'CrmTranslations.xml' did not inflate (a string)");
});

// The suite's existing tests that read an archive through host/zip-read.js, and promotion-plan.test.js, whose vendored SDK
// inflates through `zlib.inflateRawSync` (the preload answers that from the pure decoder too).
const EXISTING = ['zip-read', 'translation-labels', 'form-label-language-real-bundle', 'verify-spec', 'verify-model-app', 'promotion-plan'];

test('the existing archive tests pass with the pure codec, and zlib and a bare context answer every archive they read as it did', async (t) => {
  const dir = makeTempDir('zip-codec-');
  const env = { ...process.env, ZIP_CODEC_RECORD_DIR: dir };
  // A test file started from inside a `node --test` run inherits the runner's mark and would take itself for a nested run.
  delete env.NODE_TEST_CONTEXT;
  for (const name of EXISTING) {
    // A nested test run, under a time limit and started once more when it times out (helpers/nested-test-run.js); what a killed run recorded is removed first.
    const recorded = new Set(fs.readdirSync(dir));
    const run = await runNestedTestRun(t, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'pure-codec-preload.js'), '--test-reporter=dot', fs.readdirSync(SORTED_TESTS_DIR, { recursive: true }).map((one) => path.join(SORTED_TESTS_DIR, one)).find((one) => path.basename(one) === `${name}.test.js`)], {
      cwd: ROOT, env, label: `${name}.test.js with the pure codec`,
      beforeRetry: () => { for (const entry of fs.readdirSync(dir)) if (!recorded.has(entry)) fs.rmSync(path.join(dir, entry), { force: true }); },
    });
    assert.equal(run.status, 0, `${name}.test.js failed with the pure codec:\n${run.stdout}\n${run.stderr}`);
  }
  const counts = fs.readdirSync(dir).filter((f) => f.startsWith('counts-')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.equal(counts.length, EXISTING.length);
  assert.ok(counts.reduce((sum, c) => sum + c.readZipEntry, 0) > 0);
  const recorded = fs.readdirSync(dir).filter((f) => f.endsWith('.zip'));
  assert.ok(recorded.length >= 50, `only ${recorded.length} archives were read`);
  const bare = bareReader();
  for (const file of recorded) {
    const archive = fs.readFileSync(path.join(dir, file));
    const { name, limits, outcome } = JSON.parse(fs.readFileSync(path.join(dir, file.replace(/\.zip$/, '.json')), 'utf8'));
    assert.equal(outcomeOf(shim.readZipEntry, { archive, name, limits }), outcome, `zlib: ${file}`);
    assert.equal(outcomeOf(bare, { archive, name, limits }), outcome, `bare: ${file}`);
  }
});
