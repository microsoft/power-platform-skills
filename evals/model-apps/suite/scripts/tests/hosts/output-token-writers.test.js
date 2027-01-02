'use strict'; // @test area=hosts layer=entry kind=behaviour
// The files the plugin writes hold no access token the process obtained: the build's journal and status, a download's files, the baseline and the records beside it, and the SDK's workspace. Every writer of text that a service's
// words can reach goes through host/output-redaction.js — `writeFileSafe` and `appendFileSafe` (host/safe-fs.js), `writeFileAtomic` (host/apply-snapshot-store.js) and the workspace storage the SDK factory wraps — and this file holds
// each of them, and LISTS every other write in the plugin with the reason none of them can carry a token, so a new writer fails here until someone has decided which it is.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { writeFileSafe, appendFileSafe } = require('../../../../../../plugins/model-apps/scripts/host/safe-fs.js');
const { writeFileAtomic } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { noteToken } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const ai = require('../../../../../../plugins/model-apps/engine/features/forms/artifact-intent.js');
const { createHarness, seedForm, NOTES_CLASS_ID } = require('../helpers/form-store-harness.js');
const { scriptsMatching, productionScripts, scriptLabel, withoutComments, SCRIPTS_DIR } = require('../helpers/production-scripts.js');
const { AZ_TOKEN_READ, OBTAINS_NONE, tokenSources, obtainingExports, tokenReach } = require('../helpers/token-reach.js');
const SUITE_RUNNER = path.join(require('../helpers/plugin-root.js').TESTS_ROOT, 'scripts', 'run-tests.js');
const { TOKEN, PARTS, SECRETS, FOLDED } = require('../helpers/synthetic-token.js');
const { leaksIn } = require('../helpers/token-leaks.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const MARK = '<token>';
// A process that has obtained a token: this is what the first read from the Azure CLI, or the first request a client sends, does.
noteToken(TOKEN);

const FOLDED_JSON = (extra = {}) => JSON.stringify({ message: `Rejected bearer ${FOLDED}`, [TOKEN]: 'as a key', nested: { list: [`bearer ${TOKEN}`] }, ...extra });

// ── The writers ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('host/safe-fs.js writes a text with the token taken out of it — replaced, created exclusively, appended — and JSON that was written is still JSON; what holds none is written as it is, and bytes are bytes', () => {
  const dir = makeTempDir('safe-fs-tokens-');
  const replaced = writeFileSafe(path.join(dir, 'result.json'), `${FOLDED_JSON()}\n`);
  assert.deepStrictEqual(leaksIn(fs.readFileSync(replaced, 'utf8'), SECRETS), []);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(replaced, 'utf8')), { message: `Rejected bearer ${MARK}`, [MARK]: 'as a key', nested: { list: [`bearer ${MARK}`] } });
  writeFileSafe(path.join(dir, 'result.json'), `${FOLDED_JSON({ again: true })}\n`, { encoding: 'utf8' });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')).again, true, 'a file is replaced as it was');
  writeFileSafe(path.join(dir, 'settings.json'), `${FOLDED_JSON()}\n`, { exclusive: true, encoding: 'utf8' });
  assert.deepStrictEqual(leaksIn(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), SECRETS), [], 'an exclusive write too');
  appendFileSafe(path.join(dir, 'build-log.jsonl'), `${FOLDED_JSON({ line: 1 })}\n`);
  appendFileSafe(path.join(dir, 'build-log.jsonl'), `${JSON.stringify({ line: 2, note: 'nothing secret here' })}\n`);
  const lines = fs.readFileSync(path.join(dir, 'build-log.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.deepStrictEqual(leaksIn(lines.join('\n'), SECRETS), []);
  assert.deepStrictEqual(lines.map((line) => JSON.parse(line).line), [1, 2], 'every line is JSON still');
  writeFileSafe(path.join(dir, 'plain.txt'), 'No secret here, only text.\r\nA second line.\r\n');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'plain.txt'), 'utf8'), 'No secret here, only text.\r\nA second line.\r\n', 'a text that holds no token is written as it is');
  const bytes = Buffer.from([0x00, 0xff, 0x10, 0x80]);
  writeFileSafe(path.join(dir, 'bytes.bin'), bytes);
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'bytes.bin')), bytes, 'bytes are written as they are');
});

test('host/apply-snapshot-store.js writes the snapshot, the baseline and the records beside them with the token taken out, and JSON that was written is still JSON', () => {
  const dir = makeTempDir('snapshot-tokens-');
  writeFileAtomic(path.join(dir, 'last-applied.json'), FOLDED_JSON({ app: { uniqueName: 'contoso_app' } }));
  const written = fs.readFileSync(path.join(dir, 'last-applied.json'), 'utf8');
  assert.deepStrictEqual(leaksIn(written, SECRETS), []);
  assert.strictEqual(JSON.parse(written).app.uniqueName, 'contoso_app');
  writeFileAtomic(path.join(dir, 'clean.json'), '{"a":1}');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'clean.json'), 'utf8'), '{"a":1}');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['clean.json', 'last-applied.json'], 'no temporary file is left');
  // host/node/records*.js is the records adapter (not wired yet): it writes the same records through the same writer, and
  // host/node/state-files.js is the file port the shared Node ports (host/node/ports.js) hand a split record family, and
  // host/node/managed-bindings-store.js the managed binding store's file store (the writer's `stores.managedBindings`), which writes
  // the store's records through the same writer the store module did before its rules moved into the engine. The record families
  // whose rules moved into engine/state write through that file port, so they are not writers of their own.
  const writers = scriptsMatching(/\bwriteFileAtomic\s*\(/);
  const WRITERS = ['host/apply-snapshot-store.js', 'host/dashboard-create-journal.js', 'host/node/managed-bindings-store.js', 'host/node/records-install.js', 'host/node/records-unguarded.js', 'host/node/records.js', 'host/node/state-files.js', 'host/ordinary-view-continuation.js', 'host/primary-length-receipts.js', 'host/stable-view-refusal.js'];
  assert.deepStrictEqual(writers, WRITERS, 'the baseline and the records are written by it, and by nothing else');
  const { openUnconfirmedWebResources, unconfirmedRecordPath } = require('../../../../../../plugins/model-apps/scripts/host/web-resource-records.js');
  const environment = 'https://contoso.crm.dynamics.com';
  const record = openUnconfirmedWebResources({ workspaceDir: dir, environment });
  const id = '11111111-aaaa-4aaa-8aaa-111111111111';
  assert.strictEqual(record.note('contoso_/clean.js', id), true);
  assert.strictEqual(record.note(`contoso_/${TOKEN}.js`, id), true);
  const recovery = fs.readFileSync(unconfirmedRecordPath(dir, environment), 'utf8');
  assert.deepStrictEqual(leaksIn(recovery, SECRETS), [], 'the new recovery record goes through the same redacting writer');
  assert.strictEqual(JSON.parse(recovery).webResources['contoso_/clean.js'], id, 'ordinary resource identities are unchanged');
  // A dashboard's name is the maker's text, so the record of the dashboards a build created goes through the same writer.
  const { openDashboardCreations, dashboardCreationRecordPath } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-creation-records.js');
  const created = openDashboardCreations({ workspaceDir: dir, environment, appUniqueName: 'contoso_app', solutionUniqueName: 'ContosoSolution' });
  assert.strictEqual(created.note('Clean Overview', id), true);
  assert.strictEqual(created.note(`Rejected bearer ${TOKEN}`, id), true);
  const dashboards = fs.readFileSync(dashboardCreationRecordPath(dir, environment, 'contoso_app', 'ContosoSolution'), 'utf8');
  assert.deepStrictEqual(leaksIn(dashboards, SECRETS), [], 'the dashboard creation record goes through the same redacting writer');
  assert.strictEqual(JSON.parse(dashboards).dashboards['Clean Overview'].id, id, 'ordinary dashboard names are unchanged');
  // The record of a plain dashboard's create (host/dashboard-create-journal.js) holds the maker's name too, so it is written by the same writer.
  // A name the writer had to change does not read back as the entry meant, so it is not relied on: that create is not sent.
  const { openDashboardJournal, PREFIX } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
  const journal = openDashboardJournal({ workspaceDir: dir, environment, appUniqueName: 'contoso_app', solutionUniqueName: 'ContosoSolution', leaseOk: () => true });
  const digest = { sha256: 'a'.repeat(64), tablet: false };
  assert.strictEqual(journal.cas('Clean Overview', undefined, journal.draft('Clean Overview', id, digest, { name: 'Clean Overview' })).ok, true);
  const bearer = `Rejected bearer ${TOKEN}`;
  assert.strictEqual(journal.cas(bearer, undefined, journal.draft(bearer, '22222222-aaaa-4aaa-8aaa-222222222222', digest, { name: bearer })).ok, false, 'not relied on');
  const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((n) => walk(path.join(p, n))) : [p]);
  const journals = walk(dir).filter((p) => path.basename(p).startsWith(PREFIX));
  assert.strictEqual(journals.length, 1, 'one record of the creates');
  assert.deepStrictEqual(leaksIn(fs.readFileSync(journals[0], 'utf8'), SECRETS), [], 'the record of the creates goes through the same redacting writer');
});

test('host/node/records.js writes every record with the token taken out — a replace under its lease, an unguarded marker — and the version it answers is of the bytes on disk; an exclusive create masking would change is refused', async () => {
  const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
  const sha256Hex = (data) => require('node:crypto').createHash('sha256').update(data).digest('hex');
  const dir = makeTempDir('records-tokens-');
  const { port } = createNodeRecords({ root: dir, clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } });
  const name = `web-resource-unconfirmed.${'ab'.repeat(32)}.json`;
  const encode = (text) => new Uint8Array(Buffer.from(text));
  const written = [];
  // An exclusive create compares bytes when it is retried, so it is never given a token to mask: refused, nothing written.
  await assert.rejects(port.createExclusive(name, encode(FOLDED_JSON())), /masking changes the bytes/);
  assert.strictEqual(fs.existsSync(path.join(dir, name)), false);
  assert.strictEqual((await port.createExclusive(name, encode('{"clean":true}'))).kind, 'done');
  const lease = await port.withLease(name, { family: 'record' }, (held) => port.replaceUnderLease(held, name, encode(FOLDED_JSON({ again: true }))));
  written.push([lease.value, fs.readFileSync(path.join(dir, name))]);
  const { name: marker, id } = port.owner.uniqueName('distrust-marker');
  const published = await port.publish(marker, encode(JSON.stringify({ id, reason: `bearer ${TOKEN}` })), { action: 'create' });
  const markerFile = fs.readdirSync(dir).filter((file) => file !== name).map((file) => path.join(dir, file));
  assert.strictEqual(markerFile.length, 1, 'one marker file');
  written.push([published, fs.readFileSync(markerFile[0])]);
  for (const [answer, onDisk] of written) {
    assert.strictEqual(answer.kind, 'done');
    assert.deepStrictEqual(leaksIn(onDisk.toString('utf8'), SECRETS), []);
    assert.doesNotThrow(() => JSON.parse(onDisk.toString('utf8')), 'JSON that was written is still JSON');
    assert.strictEqual(answer.version, sha256Hex(onDisk), 'the version is of what the file holds');
  }
  assert.strictEqual(JSON.parse(written[0][1].toString('utf8')).again, true);
  // Bytes that are not UTF-8 are masked where they spell the token, and kept as they are around it.
  const binary = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(TOKEN), Buffer.from([0x80])]);
  const other = `web-resource-unconfirmed.${'cd'.repeat(32)}.json`;
  await assert.rejects(port.createExclusive(other, new Uint8Array(binary)), /masking changes the bytes/);
  assert.strictEqual((await port.createExclusive(other, encode('{}'))).kind, 'done');
  assert.strictEqual((await port.withLease(other, { family: 'record' }, (held) => port.replaceUnderLease(held, other, new Uint8Array(binary)))).value.kind, 'done');
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, other)), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(STARS(TOKEN)), Buffer.from([0x80])]));
});

// ── Bytes given to a file writer ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const STARS = (secret) => '*'.repeat(secret.length);
// A text of even length (a Uint16Array is two bytes an element) with the token in it, and what a file must hold of it.
const BYTES_TEXT = `bearer ${TOKEN} end`;
const BYTES_MASKED = `bearer ${STARS(TOKEN)} end`;
// `text` as bytes inside a larger allocation of its own: six `#` stand before it and after it, which no view below covers.
function allocationOf(text) {
  const bytes = Buffer.from(text);
  const buffer = new ArrayBuffer(bytes.length + 12);
  new Uint8Array(buffer).fill(0x23);
  new Uint8Array(buffer).set(bytes, 6);
  return { buffer, offset: 6, length: bytes.length };
}
// Every kind of view Node's file writers write as raw bytes, each covering the text in the middle of its allocation.
const VIEWS = {
  Buffer: ({ buffer, offset, length }) => Buffer.from(buffer, offset, length),
  Uint8Array: ({ buffer, offset, length }) => new Uint8Array(buffer, offset, length),
  Uint16Array: ({ buffer, offset, length }) => new Uint16Array(buffer, offset, length / 2),
  DataView: ({ buffer, offset, length }) => new DataView(buffer, offset, length),
};
// The three writers, each into a file of its own in `dir`.
const WRITERS = {
  writeFileSafe: (file, data, opts) => writeFileSafe(file, data, opts),
  'writeFileSafe exclusive': (file, data, opts) => writeFileSafe(file, data, { ...opts, exclusive: true }),
  appendFileSafe: (file, data, opts) => appendFileSafe(file, data, opts),
  writeFileAtomic: (file, data) => writeFileAtomic(file, data),
};

test('BYTES given to a file writer — a Buffer, a Uint8Array, a Uint16Array, a DataView, each a view inside a larger allocation — are written without the token: masked with as many `*`, the file as long as the view, the bytes around the view and the caller\'s memory as they were; through every writer', () => {
  const dir = makeTempDir('file-bytes-tokens-');
  const failures = [];
  for (const [kind, view] of Object.entries(VIEWS)) {
    for (const [writer, write] of Object.entries(WRITERS)) {
      const allocation = allocationOf(BYTES_TEXT);
      const before = Buffer.from(allocation.buffer).toString('latin1');
      const data = view(allocation);
      const file = path.join(dir, `${kind}-${writer.replace(/\W/g, '-')}.bin`);
      write(file, data);
      const written = fs.readFileSync(file);
      if (written.toString('latin1') !== BYTES_MASKED) failures.push(`${kind} through ${writer}: ${written.toString('latin1').slice(0, 60)}`);
      if (written.length !== data.byteLength) failures.push(`${kind} through ${writer}: ${written.length} bytes for a view of ${data.byteLength}`);
      if (Buffer.from(allocation.buffer).toString('latin1') !== before) failures.push(`${kind} through ${writer}: the caller's memory was written into`);
    }
  }
  assert.deepStrictEqual(failures, []);
  // A view from another realm (a vm context, a worker's allocation) is a view all the same.
  const { redactFileData } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const foreign = vm.runInNewContext(`new Uint8Array(${JSON.stringify([...Buffer.from(BYTES_TEXT)])})`);
  assert.strictEqual(Buffer.from(redactFileData(foreign)).toString('latin1'), BYTES_MASKED);
  const foreignClean = vm.runInNewContext('new Uint8Array([1, 2, 3])');
  assert.strictEqual(redactFileData(foreignClean), foreignClean, 'with no token: the very object');
});

test('a string a file writer DECODES — `hex`, `base64`, `base64url` — is written as its bytes without the token, the encoding left out of the masked write; one with no token is written as it was; a text in `utf8` or `latin1` is a text', () => {
  const dir = makeTempDir('file-encoded-tokens-');
  writeFileSafe(path.join(dir, 'hex.bin'), Buffer.from(`bearer ${TOKEN}`).toString('hex'), { encoding: 'hex' });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'hex.bin'), 'latin1'), `bearer ${STARS(TOKEN)}`);
  appendFileSafe(path.join(dir, 'part.bin'), Buffer.from(`part ${PARTS[1]} end`).toString('base64'), { encoding: 'base64' });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'part.bin'), 'latin1'), `part ${STARS(PARTS[1])} end`);
  writeFileSafe(path.join(dir, 'url.bin'), Buffer.from(`x ${TOKEN} y`).toString('base64url'), { encoding: 'BASE64URL', exclusive: true });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'url.bin'), 'latin1'), `x ${STARS(TOKEN)} y`);
  // The masked bytes are handed over without the encoding, which the file system would apply to them a second time.
  const recorder = recordingFs();
  writeFileSafe(path.join(dir, 'recorded.bin'), Buffer.from(`bearer ${TOKEN}`).toString('hex'), { encoding: 'hex', fs: recorder.fs });
  const [handed] = recorder.calls.filter(([name]) => name === 'writeFileSync');
  assert.ok(Buffer.isBuffer(handed[2]) && handed.length === 3, 'bytes, and no encoding with them');
  // No token: the very string and encoding reach the file system, and the file is what an unguarded write makes.
  const clean = Buffer.from('no token in these bytes \x00\xff').toString('base64');
  writeFileSafe(path.join(dir, 'clean.bin'), clean, { encoding: 'base64' });
  fs.writeFileSync(path.join(dir, 'clean-unguarded.bin'), clean, { encoding: 'base64' });
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'clean.bin')), fs.readFileSync(path.join(dir, 'clean-unguarded.bin')));
  writeFileSafe(path.join(dir, 'text.txt'), `bearer ${TOKEN}`, { encoding: 'latin1' });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'text.txt'), 'latin1'), `bearer ${MARK}`, 'a text in another text encoding is cleaned as a text');
});

test('what does not move for bytes: bytes with no token are the very object and the same file, an empty view is written as it was, two appends are two lines, and a raw ArrayBuffer — no view — is refused by Node as it always was', () => {
  const { redactFileData } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const dir = makeTempDir('file-bytes-neighbours-');
  const plain = Buffer.from('bytes with no token');
  assert.strictEqual(redactFileData(plain), plain);
  const allocation = allocationOf('a DataView with no token in it.');
  const view = new DataView(allocation.buffer, allocation.offset, allocation.length);
  assert.strictEqual(redactFileData(view), view);
  writeFileSafe(path.join(dir, 'view.bin'), view);
  fs.writeFileSync(path.join(dir, 'view-unguarded.bin'), view);
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'view.bin')), fs.readFileSync(path.join(dir, 'view-unguarded.bin')));
  const empty = new Uint8Array(0);
  assert.strictEqual(redactFileData(empty), empty);
  writeFileSafe(path.join(dir, 'empty.bin'), empty);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'empty.bin')).length, 0);
  appendFileSafe(path.join(dir, 'log.jsonl'), Buffer.from(`${JSON.stringify({ line: 1, error: `bearer ${TOKEN}` })}\n`));
  appendFileSafe(path.join(dir, 'log.jsonl'), Buffer.from(`${JSON.stringify({ line: 2 })}\n`));
  const lines = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.deepStrictEqual(lines, [{ line: 1, error: `bearer ${STARS(TOKEN)}` }, { line: 2 }], 'both lines, the first masked');
  const raw = new ArrayBuffer(4);
  assert.strictEqual(redactFileData(raw), raw, 'a raw ArrayBuffer is no view: passed on');
  assert.throws(() => appendFileSafe(path.join(dir, 'raw.bin'), raw), (error) => error.code === 'ERR_INVALID_ARG_TYPE');
  assert.ok(!fs.existsSync(path.join(dir, 'raw.bin')));
  // A piece shorter than 24 characters, in one call, is no token: each call is read alone, as a text is.
  const short = Buffer.from(`the start ${TOKEN.slice(0, 23)}`);
  assert.strictEqual(redactFileData(short), short);
  assert.strictEqual(redactFileData(TOKEN.slice(0, 23)), TOKEN.slice(0, 23));
  appendFileSafe(path.join(dir, 'short.txt'), short);
  appendFileSafe(path.join(dir, 'short.txt'), Buffer.from(TOKEN.slice(23, 40)));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'short.txt'), 'latin1'), `the start ${TOKEN.slice(0, 40)}`, 'the residual: a token split between two appends, each piece shorter than 24');
});

// A file system that writes as the real one does and records every call that is given data: what the writers handed it.
function recordingFs() {
  const calls = [];
  const record = (name) => (...args) => { calls.push([name, ...args]); return fs[name](...args); };
  return { calls, fs: { ...fs, writeFileSync: record('writeFileSync'), appendFileSync: record('appendFileSync'), openSync: record('openSync'), linkSync: record('linkSync'), renameSync: record('renameSync') } };
}

test('data that cannot be checked is NOT written: a view whose bytes cannot be read (detached), and a string whose decoding fails, throw before anything is opened — the target as it was, no temporary file, nothing handed to the file system — and the error does not hold the data', () => {
  const { redactFileData } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const dir = makeTempDir('file-unchecked-');
  const target = path.join(dir, 'target.bin');
  fs.writeFileSync(target, 'as it was');
  const detached = () => {
    const view = new Uint8Array(Buffer.from(BYTES_TEXT));
    structuredClone(view.buffer, { transfer: [view.buffer] });
    return view;
  };
  for (const [writer, write] of Object.entries({ writeFileSafe, appendFileSafe })) {
    const recorder = recordingFs();
    assert.throws(() => write(target, detached(), { fs: recorder.fs }), (error) => error instanceof TypeError && /could not be checked/.test(error.message) && !error.message.includes(TOKEN), writer);
    assert.deepStrictEqual(recorder.calls, [], `${writer}: nothing reached the file system`);
  }
  assert.throws(() => writeFileAtomic(target, detached()), /could not be checked/);
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'as it was');
  assert.deepStrictEqual(fs.readdirSync(dir), ['target.bin'], 'no temporary file is left');
  // A decoding that fails once: the file system would take the original string and decode it itself — it is never given it.
  const encoded = Buffer.from(`bearer ${TOKEN}`).toString('hex');
  const realFrom = Buffer.from;
  for (const [writer, write] of Object.entries({ writeFileSafe, appendFileSafe })) {
    let failOnce = true;
    Buffer.from = function from(value, ...rest) {
      if (failOnce && value === encoded && rest[0] === 'hex') {
        failOnce = false;
        throw new RangeError('a decoding that fails');
      }
      return realFrom.call(this, value, ...rest);
    };
    const recorder = recordingFs();
    let thrown = null;
    try {
      write(target, encoded, { encoding: 'hex', fs: recorder.fs });
    } catch (error) {
      thrown = error;
    } finally {
      Buffer.from = realFrom;
    }
    assert.strictEqual(failOnce, false, `${writer}: the decoding was tried`);
    assert.deepStrictEqual(recorder.calls.filter((call) => call.includes(encoded)), [], `${writer}: a write was given the string unchecked`);
    assert.ok(thrown !== null && /could not be checked/.test(thrown.message) && !thrown.message.includes(encoded), `${writer}: ${thrown && thrown.message}`);
    assert.deepStrictEqual(recorder.calls, [], `${writer}: nothing reached the file system`);
  }
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'as it was');
  assert.deepStrictEqual(fs.readdirSync(dir), ['target.bin']);
  // Read with no fault, the same string is checked and masked.
  assert.strictEqual(redactFileData(encoded, { encoding: 'hex' }).toString('latin1'), `bearer ${STARS(TOKEN)}`);
});

test('an append that writes part of its chunk and fails: the part it wrote is of the chunk as cleaned, the error is the file system\'s, and nothing is appended again or removed', () => {
  const dir = makeTempDir('file-append-partial-');
  const target = path.join(dir, 'build-log.jsonl');
  fs.writeFileSync(target, '{"line":0}\n');
  const failure = Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
  const calls = [];
  const partial = { ...fs, appendFileSync(file, data, ...rest) { calls.push(['appendFileSync', file]); fs.appendFileSync(file, data.subarray(0, 40), ...rest); throw failure; }, unlinkSync(...args) { calls.push(['unlinkSync', ...args]); return fs.unlinkSync(...args); }, renameSync(...args) { calls.push(['renameSync', ...args]); return fs.renameSync(...args); } };
  assert.throws(() => appendFileSafe(target, Buffer.from(`{"line":1,"error":"${TOKEN}"}\n`), { fs: partial }), (error) => error === failure);
  // appendFileSafe appends to the file in the folder's REAL path (assertSafeOutputDir resolves it with realpathSync.native), so the
  // path the append is given is that one: a temp folder reached through a link (macOS's /var is /private/var) or an 8.3 short name
  // (`C:\Users\RUNNER~1\…` on a Windows runner) is not the path the test made the file under.
  const appendedTo = path.join(fs.realpathSync.native(dir), 'build-log.jsonl');
  assert.deepStrictEqual(calls, [['appendFileSync', appendedTo]], 'one append, no retry, no delete');
  const text = fs.readFileSync(target, 'latin1');
  assert.strictEqual(text, `{"line":0}\n${`{"line":1,"error":"${STARS(TOKEN)}"}\n`.slice(0, 40)}`, 'the part written is the masked chunk\'s');
});

test('a process that has obtained NO token writes every kind of data exactly as Node does: the very argument reaches the file system — an ordinary view, an empty one, a detached one, a string to decode', () => {
  const dir = makeTempDir('file-no-token-');
  const run = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const path = require('node:path');
    const { redactFileData } = require('./host/output-redaction.js');
    const { writeFileSafe } = require('./host/safe-fs.js');
    const dir = ${JSON.stringify(dir)};
    const detached = new Uint8Array([1, 2, 3]);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    const cases = {
      view: [new DataView(Buffer.from('bearer ${TOKEN}').buffer, 0, 10)],
      empty: [new Uint8Array(0)],
      detached: [detached],
      encoded: [Buffer.from('bearer ${TOKEN}').toString('hex'), { encoding: 'hex' }],
    };
    const outcome = (write) => { try { write(); return 'written'; } catch (error) { return 'error ' + (error.code || error.name); } };
    const result = {};
    for (const [name, [data, opts]] of Object.entries(cases)) {
      const same = redactFileData(data, opts) === data;
      const guarded = outcome(() => writeFileSafe(path.join(dir, name + '.guarded'), data, opts));
      const unguarded = outcome(() => fs.writeFileSync(path.join(dir, name + '.unguarded'), data, opts));
      const bytes = (file) => (fs.existsSync(file) ? fs.readFileSync(file).toString('hex') : null);
      result[name] = { same, guarded, unguarded, equal: bytes(path.join(dir, name + '.guarded')) === bytes(path.join(dir, name + '.unguarded')) };
    }
    fs.writeSync(1, JSON.stringify(result));
  `], { cwd: path.resolve(PLUGIN_ROOT, 'scripts'), env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' }, encoding: 'utf8' });
  assert.strictEqual(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  for (const [name, outcome] of Object.entries(result)) {
    assert.deepStrictEqual(outcome, { same: true, guarded: 'written', unguarded: 'written', equal: true }, name);
  }
});

// A form whose labels hold the token — as a label a maker typed could, or an answer that echoes a header — read by the SDK, which writes the form, its metadata and the manifest into the workspace: the SDK factory's storage keeps
// the token out of every one of those files, and the SDK as the bundle ships it does not.
test('REAL BUNDLE: a success answer that repeats the token — a form whose labels hold it — reaches no file of the SDK\'s workspace made by the factory; the bundle\'s own storage writes it', async () => {
  const withToken = (formxml) => formxml
    .replace('<label description="Main" languagecode="1033" />', `<label description="Rejected bearer ${TOKEN}" languagecode="1033" />`)
    .replace('<label description="Main" languagecode="1033" />', `<label description="${FOLDED.replace(/\r\n/g, ' ')}" languagecode="1033" />`);
  const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  const read = async (makeSdk) => {
    const h = createHarness({ createSdk: makeSdk });
    try {
      const spec = {
        entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] }],
        forms: [{ entity: 'new_ticket', name: 'Main', tabs: [{ name: 'tab_main', label: 'Main', sections: [{ name: 'sec_main', label: 'Main', columns: 1, fields: ['new_name'] }] }] }],
      };
      await seedForm(h, ai.compileFormIntent(spec, spec.forms[0], { notesClassId: NOTES_CLASS_ID }).tabs);
      h.store.row = { ...h.store.row, formxml: withToken(h.store.row.formxml) };
      const dir = makeTempDir('sdk-workspace-tokens-');
      const { sdk } = await h.freshSdk(dir);
      await sdk.fetchArtifact('form', h.formId);
      return filesUnder(dir).map((file) => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]);
    } finally {
      h.cleanup();
    }
  };
  // The factory, over the production client (which sends the token, so the process has obtained it) — and the bundle's own factory over the same.
  const overProductionClient = (create) => (options) => create({ ...options, httpClient: createAzHttpClient(options.instanceUrl, { getToken: () => TOKEN, request: async ({ method, url, headers, body }) => {
    const verb = method.toLowerCase();
    const res = method === 'GET' || method === 'DELETE' ? await options.httpClient[verb](url, { headers }) : await options.httpClient[verb](url, typeof body === 'string' ? JSON.parse(body) : body, { headers });
    return { statusCode: res.status, headers: res.headers || {}, body: typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? null) };
  } }) });
  const control = await read(overProductionClient(bundle.createMakerSdk));
  assert.ok(control.some(([, text]) => leaksIn(text, SECRETS).length > 0), 'the control: the bundle\'s own storage writes the token into the workspace — so the scenario is the exposure');
  const guarded = await read(overProductionClient(createMakerSdk));
  assert.ok(guarded.length >= 3, 'the form, its metadata and the manifest are written');
  for (const [name, text] of guarded) {
    assert.deepStrictEqual(leaksIn(text, SECRETS), [], `${name} holds the token`);
    assert.doesNotThrow(() => JSON.parse(text), `${name} is still JSON`);
  }
  assert.ok(guarded.some(([, text]) => text.includes(MARK)), 'and the marker stands where the token was');
});

// ── Every other write in the plugin ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// A call that writes or copies a file's content: `fs.writeFileSync`, `fsx.writeFileSync(fd, …)`, `fs.promises.writeFile`, `appendFileSync`, `createWriteStream`, `writeSync`, `copyFileSync`, `cpSync`.
const WRITES = /\.(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|writeSync|copyFileSync|copyFile|cpSync)\s*\(/;

// The writers that clean what they write first, and what makes each one so.
const GUARDED_WRITERS = {
  'host/safe-fs.js': /redactFileData\(data, opts\)/,
  'host/apply-snapshot-store.js': /fs\.writeFileSync\(fd, redactFileData\(text\)\)/,
  // The exclusive create the managed download's fragments file is made with: the caller hands the output guard as `redact` (host/managed-fragments.js
  // and host/node/state-files.js both hand redactFileData, checked for every caller below), and the text is written only through it.
  'host/exclusive-file.js': /fs\.writeFileSync\(fd, redact\(text\)\)/,
  // The records adapter masks the bytes once, before any write (and its version is of what the file holds): redacted as the text they
  // spell, as today's writers' texts are (host/node/records.js onDisk, checked below), then written through writeFileAtomic, or the
  // staging file of a page record that today's page writers stage the same way.
  'host/node/records-unguarded.js': /const data = bounded\(onDisk\(body\), 'publish'\);/,
};

// The writers that are not guarded, and why none of them can write a token: each writes what the plugin made itself, or what a person gave it, never a word of a service's, or runs in a process that obtains no token.
const OTHER_WRITERS = {
  'host/solution-settings-node.js': 'the Node ports of solution.settings (scripts/solution-settings.js): its template goes through `files.writeOut` → `writeFileSafe`, handed `leaving(text)` by the operation\'s rules (engine/features/solution/settings-run.js), and both streams through its own `guardOutput`; the copy of the settings and the package it hands pac are data for another program, never altered',
  'host/private-folder.js': 'the copy of the settings file the person gave, made private for pac: their own bytes',
  'host/private-file-parts.js': 'a data fix\'s result, in the folder only its maker can read. It holds the rows\' outcomes as the SDK answered them — a service\'s words about a row among them — and is written as host/private-folder.js has always written a data fix\'s files: unguarded, because only the file\'s owner can read it. The writer is new; what is written, and where, is not',
  'host/lease-claims.js': 'the token of a lock or of a claim on one, under its staged name: an owner record (a process id, a host, a time) and a random part',
  'host/made-here-account.js': 'the note that this account made an app or a page: their ids, an environment\'s host and a time, one line of a file only this account can read',
  'host/temp-workspace.js': 'the owner record of a temporary folder: a process id, a host and a time',
  'host/node/records-install.js': 'the quarantine archive of an unreadable configuration create receipt, for the records adapter (not wired yet): copied unaltered as host/node/ports/receipts.js copies it; the marker it installs is masked by host/node/records.js onDisk first',
  'host/node/ports/receipts.js': 'the quarantine archive of an unreadable configuration create receipt (engine/features/configuration/configuration-create-state.js): its own bytes, which this plugin wrote through `writeFileAtomic`, copied unaltered so a person can compare them; the receipt and its markers go through `files.writeAtomic`',
  'lib/telemetry/lib/emit-dispatcher.js': 'telemetry events, in a hook process that obtains no token, limited to the approved fields',
  'lib/telemetry/lib/local-log.js': 'the local mirror of those events',
  'lib/telemetry/lib/user-config.js': 'the telemetry choice a person made',
  'lib/telemetry/region/region-cache.js': 'a cached region name',
  'capture-fixture.js': 'a developer tool that copies test fixtures; it reads nothing from a service',
  'host/page-manifest-node.js': 'writes the manifest of a page from its own source (generate-page-manifest.js); it reads nothing from a service',
  'host/worker-output-node.js': 'a sidecar of the page worker\'s own file path and state (genpage-worker-output.js); it reads nothing from a service',
  'host/intent-promotion-node.js': 'writes the spec the agent gave back with pages added from its intent (promote-intent-pages.js); it calls no service',
  'regenerate-verified-icons.js': 'a developer tool that regenerates a list of icon names',
  'smoke-eval.js': 'a developer tool that writes a spec for an eval',
  'host/page-plan-write-node.js': 'writes the plan the agent gave (write-page-plan.js); it calls no service',
  'host/bundle-engine.js': 'a build tool that joins the engine\'s source files (or those of the folder a person names) into one script with its loader, and writes it to the file a person names; it reads source text only and calls no service',
};
// Every one of those that runs in a process that could hold a token is checked to reach nothing that obtains one: not by a list of
// names to keep up to date, but by following its requires to the modules that ask the Azure CLI for a token and taking every export of
// those as one that obtains a token unless it is listed as obtaining none (helpers/token-reach.js).
// Where the scan cannot follow a require, and why that one obtains no token:
const UNFOLLOWED = {
  'regenerate-verified-icons.js: require(iconsPath) is not a literal path, so where it leads is not followed':
    'the icon package this developer tool has just installed into a temporary folder: a package, not plugin code',
  // The scan reads text: these are words of the bundler's own refusal messages, inside string literals, not loads.
  'host/bundle-engine.js: an import, which is not followed': 'the text of the message that refuses a dynamic import() in an engine file; the bundler itself has none',
  "host/bundle-engine.js: require(\\'<relative path>\\') is not a literal path, so where it leads is not followed":
    'the text of the two messages that refuse a computed require and a require read as a value in an engine file',
};
const assertObtainsNoToken = (label) => {
  const findings = tokenReach(productionScripts().find((candidate) => scriptLabel(candidate) === label));
  assert.deepStrictEqual(findings.filter((finding) => !Object.hasOwn(UNFOLLOWED, finding)), [], `${label} reaches nothing that obtains a token`);
};

test('every write of file content in the plugin is a guarded writer or one of a listed few that cannot carry a token — a new writer fails here until it is one or the other', () => {
  const found = scriptsMatching(WRITES);
  assert.deepStrictEqual(found, [...Object.keys(GUARDED_WRITERS), ...Object.keys(OTHER_WRITERS)].sort(), 'a writer was added or removed: say which kind it is');
  for (const [label, evidence] of Object.entries(GUARDED_WRITERS)) {
    const file = productionScripts().find((candidate) => scriptLabel(candidate) === label);
    assert.match(withoutComments(fs.readFileSync(file, 'utf8')), evidence, `${label} cleans the text it writes`);
  }
  // The records adapter's writers are handed bytes masked by one function of the adapter, and only the archive is not (above).
  const records = withoutComments(fs.readFileSync(productionScripts().find((candidate) => scriptLabel(candidate) === 'host/node/records.js'), 'utf8'));
  assert.match(records, /const redacted = redactOutput\(text\);/, 'host/node/records.js masks the bytes it hands its writers');
  assert.match(records, /createUnguarded\(grant, \{[^}]*\bonDisk\b/, 'and hands that mask to its page writers');
  assert.match(records, /archive \? Buffer\.from\(ownedCopy\(bytes\)\) : onDisk\(bytes\)/, 'and to the quarantine marker');
  // The listed writers that hand data on unaltered stay so: the settings a person gave and the package handed to pac are not masked.
  for (const label of ['host/solution-settings-node.js', 'host/private-folder.js']) {
    const file = productionScripts().find((candidate) => scriptLabel(candidate) === label);
    assert.doesNotMatch(withoutComments(fs.readFileSync(file, 'utf8')), /redactFileData/, `${label} writes its data as it is`);
  }
  // The page writers' command lines, as well as the hosts they hand their writes to, obtain no token.
  for (const label of ['capture-fixture.js', 'generate-page-manifest.js', 'genpage-worker-output.js', 'promote-intent-pages.js', 'write-page-plan.js', 'host/page-manifest-node.js', 'host/worker-output-node.js', 'host/intent-promotion-node.js', 'regenerate-verified-icons.js', 'smoke-eval.js', 'host/page-plan-write-node.js', 'host/temp-workspace.js', 'host/private-folder.js', 'host/bundle-engine.js']) {
    assertObtainsNoToken(label);
  }
});

// host/exclusive-file.js writes only through the `redact` its caller hands it, so it is as strong as the weakest caller: every
// production script that loads it is found here, and each mention of createExclusiveFile in it is either the load itself or a call
// whose fourth argument hands on the output guard, host/output-redaction.js redactFileData — the one function host/safe-fs.js writes through.
const EXCLUSIVE_LOAD = /(?:const \{ createExclusiveFile \} = require\('(?:\.\/|(?:\.\.\/)+(?:lib\/)?)exclusive-file\.js'\);|require\('(?:\.\/|(?:\.\.\/)+(?:lib\/)?)exclusive-file\.js'\)\.createExclusiveFile\()/g;
const EXCLUSIVE_GUARDED_CALL = /createExclusiveFile\([^(),]+(?:\(\))?, [^(),]+, [^(),]+, \(data\) => (?:require\('(?:\.\/|(?:\.\.\/)+)(?:host\/)?output-redaction\.js'\)\.)?redactFileData\(data\)\)/g;
function exclusiveFileCallerProblems(label, source) {
  const text = withoutComments(source);
  const problems = [];
  const mentions = (text.match(/\bcreateExclusiveFile\b/g) || []).length;
  const loads = (text.match(EXCLUSIVE_LOAD) || []).length;
  const guarded = (text.match(EXCLUSIVE_GUARDED_CALL) || []).length;
  // A destructured load is one mention more than its calls; an inline `require(...).createExclusiveFile(` load is its call's own mention.
  const destructured = /const \{ createExclusiveFile \} = require\(/.test(text) ? 1 : 0;
  if (!guarded || mentions !== guarded + destructured) problems.push(`${label}: ${mentions - destructured} use(s) of createExclusiveFile, ${guarded} handing redactFileData as its redact`);
  if (!loads) problems.push(`${label}: loads host/exclusive-file.js in a way this check does not read`);
  if (!/require\('(?:\.\/|(?:\.\.\/)+)(?:host\/)?output-redaction\.js'\)/.test(text)) problems.push(`${label}: its redactFileData is not host/output-redaction.js's`);
  return problems;
}

test('every production caller of host/exclusive-file.js hands it the output guard, redactFileData, as what it writes through', () => {
  const callers = productionScripts()
    .filter((file) => scriptLabel(file) !== 'host/exclusive-file.js' && /exclusive-file(?:\.js)?['"]/.test(withoutComments(fs.readFileSync(file, 'utf8'))))
    .map((file) => [scriptLabel(file), fs.readFileSync(file, 'utf8')]);
  assert.deepStrictEqual(callers.map(([label]) => label).sort(), ['host/managed-fragments.js', 'host/node/state-files.js'], 'a caller of host/exclusive-file.js was added or removed');
  for (const [label, source] of callers) assert.deepStrictEqual(exclusiveFileCallerProblems(label, source), [], `${label} hands the guard`);
  // The check is not satisfied by a caller that hands another function, takes redactFileData from elsewhere, or adds an unguarded call.
  for (const [label, source] of callers) {
    for (const mutant of [
      source.replace(/\(data\) => (?:require\([^)]*\)\.)?redactFileData\(data\)/, '(data) => String(data)'),
      source.replace(/require\('((?:\.\/|(?:\.\.\/)+)(?:host\/)?)output-redaction\.js'\)/g, "require('$1redact-nothing.js')"),
      `${source}\nmodule.exports.again = (fs, f, t) => require('./exclusive-file.js').createExclusiveFile(fs, f, t, (d) => d);\n`,
    ]) {
      assert.notStrictEqual(mutant, source, `${label}: the mutant changes the caller`);
      assert.notDeepStrictEqual(exclusiveFileCallerProblems(label, mutant), [], `${label}: a caller that does not hand redactFileData fails`);
    }
  }
});

test('the plugin writes to its descriptors only through the streams a script prints on — the one raw write is guarded by its own, and no child inherits them in a script that obtains a token', () => {
  assert.deepStrictEqual(scriptsMatching(/\bwriteSync\(\s*[12]\b/), ['host/solution-settings-node.js'], 'the note solution-settings.js leaves at the end of a run goes through its own `leaving`');
  assert.deepStrictEqual(scriptsMatching(/\.pipe\(\s*process\.std(?:out|err)|process\.std(?:out|err)\.(?:_|fd\b)|\.writeSync\(\s*process\.std/), [], 'nothing is piped to a stream, and none is written below `write`');
  // A child that inherits the streams writes to them without passing through this process: these are developer tools, which obtain no token.
  assert.deepStrictEqual(scriptsMatching(/stdio\s*:\s*(?:'inherit'|"inherit"|\[[^\]]*['"]inherit['"])/), ['launch-playwright-mcp.js', 'regenerate-verified-icons.js']);
  for (const label of ['launch-playwright-mcp.js', 'regenerate-verified-icons.js']) {
    assertObtainsNoToken(label);
  }
  // The test runner was the third such tool while it sat in the plugin's scripts/; it is the suite's now (evals/model-apps/suite), out of
  // the scan above, and is held to the same rule here: its children inherit the streams, so it reaches nothing that obtains a token.
  const runner = fs.readFileSync(SUITE_RUNNER, 'utf8');
  assert.match(withoutComments(runner), /stdio\s*=\s*'inherit'/, 'the runner hands its streams to its children');
  // az-guard.js is copied into pcf too, so it requires the process runner by a joined path (each plugin's own roots helper says
  // which plugin's): the scan cannot follow that one require, and the module it names is held to the rule on its own instead.
  const joined = "az-guard.js: require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'process-runner.js') is not a literal path, so where it leads is not followed";
  assert.deepStrictEqual(tokenReach(SUITE_RUNNER), [joined], 'scripts/run-tests.js reaches nothing that obtains a token');
  assert.deepStrictEqual(tokenReach(path.join(SCRIPTS_DIR, 'host', 'process-runner.js')), [], 'the process runner az-guard.js loads obtains no token');
  assert.ok(runner.includes("require('../../../../plugins/model-apps/scripts/host/output-redaction.js')"), 'the scan follows the runner into the plugin');
});

test('every place a token is read from the Azure CLI or sent to a service notes it: the reads of the Azure CLI and the two senders', () => {
  const notes = (label) => withoutComments(fs.readFileSync(productionScripts().find((file) => scriptLabel(file) === label), 'utf8')).match(/noteToken\(/g) || [];
  assert.strictEqual(notes('host/dataverse-auth.js').length, 3, 'the synchronous and the asynchronous read of the Azure CLI, and the loop of dataverseRequest');
  // The SDK's HTTP client is the engine's policy (engine/transport/http-client.js), which tells its host each token before each request;
  // on the command line that host is host/sdk-http-client.js, which must hand it host/output-redaction.js's noteToken.
  const engineClient = withoutComments(fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'transport', 'http-client.js'), 'utf8'));
  assert.strictEqual((engineClient.match(/\bnoteToken\(/g) || []).length, 1, 'the SDK\'s HTTP client, before each request');
  // A caller may add its own hook (a gated session learns the credential each attempt carries); the redaction's noteToken is
  // still called first on every token, so the hook adds a listener and never replaces it.
  assert.match(withoutComments(fs.readFileSync(productionScripts().find((file) => scriptLabel(file) === 'host/sdk-http-client.js'), 'utf8')), /^\s+noteToken: typeof deps\.noteToken === 'function' \? \(token\) => \{ noteToken\(token\); deps\.noteToken\(token\); \} : noteToken,$/m, 'the command line\'s client is told to note them');
  // The one-process dispatcher reads its tokens through its own source, so that they never enter the per-process memo another caller
  // in that process could be handed (host/node/engine-node-tokens.js says why it is not a call to getAuthToken). It notes each one too.
  assert.strictEqual(notes('host/node/engine-node-tokens.js').length, 1, 'the dispatcher\'s token source, on each read');
  assert.deepStrictEqual(scriptsMatching(AZ_TOKEN_READ), ['host/dataverse-auth.js', 'host/node/engine-node-tokens.js'], 'and the Azure CLI is asked for a token in these two places only');
});

test('the token sources the writer pin follows are the modules that ask the Azure CLI, and every export of theirs obtains a token unless listed with why — a new one is covered as it is exported', () => {
  assert.deepStrictEqual(tokenSources().map(scriptLabel).sort(), ['host/dataverse-auth.js', 'host/node/engine-node-tokens.js']);
  for (const [label, none] of Object.entries(OBTAINS_NONE)) {
    const file = tokenSources().find((candidate) => scriptLabel(candidate) === label);
    assert.ok(file, `${label}, listed as exporting what obtains no token, is a token source`);
    for (const name of Object.keys(none)) assert.ok(Object.hasOwn(require(file), name), `${label} still exports ${name}`);
  }
  const obtaining = obtainingExports();
  for (const name of ['createAzTokenSource', 'legacyTokenGetter', 'azProfileIdentity', 'tokenExpiry', 'tokenFailureText', 'azTokenArgs']) {
    assert.ok(obtaining['host/node/engine-node-tokens.js'].includes(name), `${name} counts`);
  }
  for (const name of ['getAuthToken', 'getAuthTokenAsync', 'getPowerAppsToken', 'getPowerAppsTokenAsync', 'dataverseRequest', 'preflightAuth']) {
    assert.ok(obtaining['host/dataverse-auth.js'].includes(name), `${name} counts`);
  }
});

test('the writer pin catches a planted unguarded writer that obtains a token — directly from a source, through a factory of another module, or in a way it cannot follow', () => {
  const dir = makeTempDir('token-reach-');
  const real = (label) => JSON.stringify(productionScripts().find((candidate) => scriptLabel(candidate) === label).split(path.sep).join('/'));
  const plant = (name, code) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `'use strict';\nconst fs = require('node:fs');\n${code}\nfs.writeFileSync('out.txt', String(made));\n`);
    return file;
  };
  // Every export of a source that is not listed as obtaining none, taken by itself, is caught: the list is the modules' own exports.
  for (const [label, names] of Object.entries(obtainingExports())) {
    for (const name of names) {
      const findings = tokenReach(plant('direct.js', `const { ${name} } = require(${real(label)});\nconst made = ${name};`));
      assert.deepStrictEqual(findings, [`direct.js: takes ${name} from ${label}, which obtains a token`]);
    }
  }
  // The factories of modules that are not sources are seen through: what they take from a source is what the writer would run.
  const through = [
    ['host/engine-node-host.js', 'createNodeEngine', /host\/engine-node-host\.js: takes (?:createAzTokenSource|legacyTokenGetter) from host\/node\/engine-node-tokens\.js/],
    ['host/maker-sdk.js', 'createMakerSdk', /from host\/dataverse-auth\.js, which obtains a token/],
    ['host/sdk-http-client.js', 'createAzHttpClient', /host\/sdk-http-client\.js: takes getAuthToken from host\/dataverse-auth\.js/],
    ['host/genpage-sdk.js', 'makeGenpageSdk', /from host\/dataverse-auth\.js, which obtains a token/],
    ['host/sdk-first.js', 'sdkFirst', /from host\/dataverse-auth\.js, which obtains a token/],
  ];
  for (const [label, name, expected] of through) {
    const findings = tokenReach(plant('factory.js', `const made = require(${real(label)}).${name};`));
    assert.ok(findings.some((finding) => expected.test(finding)), `${name}: ${findings.join('\n')}`);
  }
  // A module of the writer's own that wraps one is followed as well.
  fs.writeFileSync(path.join(dir, 'wrapper.js'), `module.exports = () => require(${real('host/node/engine-node-tokens.js')}).createAzTokenSource();\n`);
  assert.deepStrictEqual(tokenReach(plant('wrapped.js', "const made = require('./wrapper.js')();")), ['wrapper.js: takes createAzTokenSource from host/node/engine-node-tokens.js, which obtains a token']);
  // What cannot be told is a finding too: a source taken whole or with a rest pattern, a require of a computed path, an import.
  assert.deepStrictEqual(tokenReach(plant('whole.js', `const auth = require(${real('host/dataverse-auth.js')});\nconst made = auth;`)), ['whole.js: takes host/dataverse-auth.js whole, so what it calls cannot be told']);
  assert.deepStrictEqual(tokenReach(plant('rest.js', `const { parseArgs, ...made } = require(${real('host/dataverse-auth.js')});`)), ['rest.js: takes host/dataverse-auth.js whole, so what it calls cannot be told']);
  assert.deepStrictEqual(tokenReach(plant('computed.js', "const where = './wrapper.js';\nconst made = require(where);")), ['computed.js: require(where) is not a literal path, so where it leads is not followed']);
  assert.deepStrictEqual(tokenReach(plant('imported.js', "const made = import('./wrapper.js');")), ['imported.js: an import, which is not followed']);
  // And what is listed as obtaining none is not a finding.
  assert.deepStrictEqual(tokenReach(plant('safe.js', `const { parseArgs, emitResult } = require(${real('host/dataverse-auth.js')});\nconst made = [parseArgs, emitResult];`)), []);
  // A file of the suite (its runner) names the plugin by a relative path that climbs out of its own folder: that require is followed
  // like any other. A writer planted at a path of the suite (read from the text given, never written there) climbs into the plugin
  // with the same '../../../../plugins/model-apps/' the runner spells, so the edge that enters the plugin is itself relative, on any
  // drive the temporary folder is on, and it must lead to the token source — directly, or through a plugin module that wraps one.
  const atSuite = path.join(path.dirname(SUITE_RUNNER), 'planted-writer.js');
  assert.ok(!fs.existsSync(atSuite), `${atSuite} is a virtual path: nothing is there to read instead of the planted text`);
  const fromSuite = (code) => tokenReach(atSuite, `'use strict';\nconst fs = require('node:fs');\n${code}\nfs.writeFileSync('out.txt', String(made));\n`);
  assert.deepStrictEqual(fromSuite("const { getAuthToken } = require('../../../../plugins/model-apps/scripts/host/dataverse-auth.js');\nconst made = getAuthToken;"),
    ['planted-writer.js: takes getAuthToken from host/dataverse-auth.js, which obtains a token']);
  const wrapped = fromSuite("const made = require('../../../../plugins/model-apps/scripts/host/engine-node-host.js').createNodeEngine;");
  assert.ok(wrapped.some((finding) => /^host\/engine-node-host\.js: takes (?:createAzTokenSource|legacyTokenGetter) from host\/node\/engine-node-tokens\.js/.test(finding)), wrapped.join('\n'));
  // And the same relative edge to what obtains none is not a finding.
  assert.deepStrictEqual(fromSuite("const { parseArgs } = require('../../../../plugins/model-apps/scripts/host/dataverse-auth.js');\nconst made = parseArgs;"), []);
  // A file one folder down climbs to the wrapper above with '../', which is relative wherever the temporary folder is.
  fs.mkdirSync(path.join(dir, 'sub'));
  assert.deepStrictEqual(tokenReach(plant(path.join('sub', 'climbing.js'), "const made = require('../wrapper.js')();")),
    ['wrapper.js: takes createAzTokenSource from host/node/engine-node-tokens.js, which obtains a token']);
  // And straight into the product file, as the runner spells it from its own folder. A temporary folder on another drive than the
  // checkout (Windows) has no relative spelling to it: path.relative gives the absolute path, the case `direct.js` covers above.
  const outward = path.relative(dir, productionScripts().find((candidate) => scriptLabel(candidate) === 'host/dataverse-auth.js')).split(path.sep).join('/');
  assert.deepStrictEqual(tokenReach(plant('outward.js', `const { getAuthToken } = require(${JSON.stringify(outward)});\nconst made = getAuthToken;`)),
    ['outward.js: takes getAuthToken from host/dataverse-auth.js, which obtains a token']);
});

test('emitResult cleans the text it prints, where the stream\'s write has been replaced — a host that runs a script in its own process, a test that captures it', () => {
  const { emitResult } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const printed = { stdout: [], stderr: [] };
  const ended = { code: null };
  const real = { exit: process.exit, stdout: process.stdout.write, stderr: process.stderr.write };
  process.exit = (code) => { ended.code = code; throw ended; };
  process.stdout.write = (chunk) => { printed.stdout.push(String(chunk)); return true; };
  process.stderr.write = (chunk) => { printed.stderr.push(String(chunk)); return true; };
  const codes = [];
  try {
    for (const [ok, payload, options] of [
      [true, { message: `Rejected bearer ${FOLDED}`, [TOKEN]: 'key', list: [TOKEN] }],
      [true, { accent: 'é', message: `bearer ${TOKEN}` }, { ascii: true }],
      [false, new Error(`push failed: Rejected bearer ${FOLDED}`)],
      [false, { ok: false, error: `Rejected bearer ${TOKEN}`, detail: FOLDED }],
      [false, { ok: false, errors: [`bearer ${TOKEN}`] }],
      [false, `plain text ${TOKEN}`],
    ]) {
      try { emitResult(ok, payload, options); } catch (thrown) { if (thrown !== ended) throw thrown; }
      codes.push(ended.code);
    }
  } finally {
    process.exit = real.exit;
    process.stdout.write = real.stdout;
    process.stderr.write = real.stderr;
  }
  assert.deepStrictEqual(codes, [0, 0, 1, 1, 1, 1]);
  assert.deepStrictEqual(leaksIn(printed.stdout.join(''), SECRETS), []);
  assert.deepStrictEqual(leaksIn(printed.stderr.join(''), SECRETS), []);
  assert.deepStrictEqual(JSON.parse(printed.stdout[0]), { message: `Rejected bearer ${MARK}`, [MARK]: 'key', list: [MARK] }, 'the result is JSON still, and says what it said');
  assert.strictEqual(printed.stdout[1], `{"accent":"\\u00e9","message":"bearer ${MARK}"}\n`);
  assert.strictEqual(printed.stderr[0], `push failed: Rejected bearer ${MARK}\n`);
  assert.ok(printed.stderr.some((line) => line === `Rejected bearer ${MARK}\n`) && printed.stderr.some((line) => line === `plain text ${MARK}\n`));
});
