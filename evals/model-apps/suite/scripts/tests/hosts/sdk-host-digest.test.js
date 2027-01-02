'use strict'; // @test area=hosts layer=recorded kind=behaviour
// The SDK host's digest (engine/transport/sdk-host-digest.js): the one maker of the `sha256` member of the SDK's host record, bound over
// the Node hash port for the sessions that opt in (engine/transport/sdk-facade.js `hostHash`: on the command line, an apply's two build
// bases, scripts/host/build-root-bases.js makeApplyBases, and its page backend, scripts/host/engine-build-parts.js `genpage`). The SDK uses it for the two digests of each workspace
// baseline - the raw digest of the stored text and the canonical digest of its value - and for nothing else, so a digest that is not
// byte for byte the SDK's own would make every stored baseline read as corrupt or edited. Pinned here:
//   - the opt-in: only a session that asks is handed the digest, as a null-prototype record of sha256 alone, and the embedding
//     adapter loads the maker only for a hash port;
//   - the member: made only over a whole `hash` port, read once, handed bytes only, frozen, and answering what the engine's
//     plain-JavaScript SHA-256 answers for every view the SDK can hand it, on Node and in a bare V8 realm, each asked of the SDK's own;
//   - the SDK takes it: its known-answer checks at bind pass, and a digest that fails them is refused there;
//   - the differential: the same scenario - fetch, read back, a reformatted baseline whose value is the same, a real edit, a
//     corrupt baseline, a refetch and a legacy header migrated - run through the command line's factory opted in (host digest) and
//     not (the SDK's own digest) writes the same files, byte for byte (only the fetch times differ),
//     sends the same requests and answers the same; and the host digest is the one that hashed both kinds of message;
//   - a digest failing after bind (it throws, answers a promise or malformed hex, or a wrong digest of the right form): what the SDK
//     call has written by then, reopened with the SDK's own digest; and the Node port never failing on a message the SDK can hand it;
//   - a view whose buffer was transferred away: the Node port's own convention (the empty message), where the SDK's own digest throws.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const H = require('../helpers/push-result-bundles.js');
const S = require('../helpers/push-result-scenarios.js');
const { loadBare } = require('../helpers/bare-context.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { sdkHostDigest } = require('../../../../../../plugins/model-apps/engine/transport/sdk-host-digest.js');
const { sdkHostFunctions } = require('../../../../../../plugins/model-apps/engine/transport/sdk-host.js');
const { sha256Hex: engineSha256 } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { hashPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/hash.js');

const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const TEXT_PREFIX = 'cds-workspace-baseline-text-v1\n';
const VALUE_PREFIX = 'cds-workspace-baseline-value-v1\n';

// Every form of bytes the SDK can hand its digest: a fresh Uint8Array (its UTF-8 encoder's answer), a Buffer-backed one, a sub-view
// of a larger buffer (one of its known-answer checks), another realm's and an empty one. A view whose buffer was transferred away is
// not among them (detachedView below): the SDK never hands one, and its own digest throws on one.
function views() {
  const big = Uint8Array.from({ length: 3000 }, (_, i) => (i * 31 + 7) & 0xff);
  return [
    ['empty', new Uint8Array(0)],
    ['abc', Uint8Array.from([0x61, 0x62, 0x63])],
    ['abc at offset 1 of #abc#', Uint8Array.from([0x23, 0x61, 0x62, 0x63, 0x23]).subarray(1, 4)],
    ['a Buffer of UTF-8', new Uint8Array(Buffer.from(`${TEXT_PREFIX}{"name":"\u00e9\u6f22\ud83d\ude00"}`, 'utf8'))],
    ['a Buffer itself', Buffer.from(`${VALUE_PREFIX}{}`, 'utf8')],
    ['3000 bytes', big],
    ['a sub-view of 3000 bytes', big.subarray(17, 2999)],
    ['another realm', vm.runInNewContext('new Uint8Array([1, 2, 3])')],
  ];
}

function detachedView() {
  const gone = new Uint8Array(new ArrayBuffer(4));
  structuredClone(gone.buffer, { transfer: [gone.buffer] });
  return gone;
}

test('the member is made only over an own data `hash` holding an own data `sha256Hex` function, read once, as a frozen null-prototype record handed bytes only', () => {
  for (const ports of [undefined, null, {}, { hash: undefined }, { hash: null }, { hash: {} }, { hash: { sha256Hex: 'x' } }, { hash: 'x' }]) {
    assert.equal(sdkHostDigest(ports), undefined, `no member over ${JSON.stringify(ports)}`);
  }
  const calls = [];
  const port = { sha256Hex(bytes) { calls.push([this, bytes]); return EMPTY; } };
  const ports = { hash: port };
  const host = sdkHostDigest(ports);
  assert.equal(Object.getPrototypeOf(host), null, 'the record has no prototype, so nothing inherited is visible on it');
  assert.deepEqual(Reflect.ownKeys(host), ['sha256']);
  assert.ok(Object.isFrozen(host));
  const sha256Hex = port.sha256Hex;
  port.sha256Hex = () => { throw new Error('read again'); };
  ports.hash = null;
  for (let i = 0; i < 3; i += 1) host.sha256(new Uint8Array(0));
  assert.equal(calls.length, 3, 'the port and its method are read once, when the member is made');
  assert.ok(calls.every(([self]) => self === port), 'the method is called on its port');
  port.sha256Hex = sha256Hex;
  for (const notBytes of ['abc', [0x61], new ArrayBuffer(1), new Uint16Array(1), new DataView(new ArrayBuffer(1)), null, undefined, 42]) {
    assert.throws(() => host.sha256(notBytes), { code: 'SUPPORT_NOT_BYTES' }, `${Object.prototype.toString.call(notBytes)} is refused`);
  }
  assert.equal(calls.length, 3, 'what is not bytes never reaches the port');
});

// A revoked proxy throws from every trap; a live one is not told apart by any engine API (no Node global), so the maker refuses it only
// where the host hands a test for one (`isProxy`: the command line hands Node's util.types.isProxy, scripts/host/sdk-bundle.js).
function revokedProxy() {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

test('the member refuses, unread, an inherited or accessor `hash` or `sha256Hex`, a list, a revoked proxy, and a live proxy where the host can tell one', () => {
  const whole = hashPort();
  let reads = 0;
  const getter = (value) => ({ get() { reads += 1; return value; }, enumerable: true, configurable: true });
  const refused = {
    'an inherited hash': Object.create({ hash: whole }),
    'an inherited sha256Hex': { hash: Object.create(whole) },
    'an accessor hash': Object.defineProperty({}, 'hash', getter(whole)),
    'an accessor sha256Hex': { hash: Object.defineProperty({}, 'sha256Hex', getter(whole.sha256Hex)) },
    'a list as the port': { hash: Object.assign([], { sha256Hex: whole.sha256Hex }) },
    'a revoked proxy as the ports': revokedProxy(),
    'a revoked proxy as the port': { hash: revokedProxy() },
  };
  for (const [label, ports] of Object.entries(refused)) assert.equal(sdkHostDigest(ports), undefined, label);
  assert.equal(reads, 0, 'no getter is run');
  const isProxy = require('node:util').types.isProxy;
  const live = {
    'a proxy of the ports': new Proxy({ hash: whole }, {}),
    'a proxy of the port': { hash: new Proxy(whole, {}) },
    'a proxy of its function': { hash: { sha256Hex: new Proxy(whole.sha256Hex, {}) } },
  };
  for (const [label, ports] of Object.entries(live)) assert.equal(sdkHostDigest(ports, { isProxy }), undefined, label);
  assert.equal(sdkHostDigest({ hash: whole }, { isProxy }).sha256(Uint8Array.from([0x61, 0x62, 0x63])), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'the Node port itself is taken');
});

test('the command line\'s raw SDK factory refuses an opt-in that is not the hash port itself - inherited, an accessor or a proxy - before anything is sent', () => {
  const commandLine = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js')).createMakerSdk;
  const { node } = H.today();
  const org = S.viewOrg({ answer: S.NO_CONTENT });
  const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const base = () => ({ workspaceStorage: node.createNodeWorkspaceStorage(makeTempDir('sdk-host-digest-refuse-')), instanceUrl: H.ORIGIN, httpClient });
  const whole = hashPort();
  const given = {
    'an inherited port': Object.create(whole),
    'an accessor sha256Hex': Object.defineProperty({}, 'sha256Hex', { get: () => whole.sha256Hex, enumerable: true }),
    'a proxy of the port': new Proxy(whole, {}),
    'a proxy of its function': { sha256Hex: new Proxy(whole.sha256Hex, {}) },
  };
  for (const [label, hostHash] of Object.entries(given)) assert.throws(() => commandLine({ ...base(), hostHash }), { code: 'PORT_MISSING' }, label);
  // An accessor opt-in is refused for what it is - the opt-in itself, not a port missing its member - and its getter is never run. That
  // holds at this raw factory (sdk-bundle.js); the decorated scripts/host/maker-sdk.js copies its options first (engine/transport/sdk-facade.js).
  let reads = 0;
  const accessor = Object.defineProperty(base(), 'hostHash', { get: () => { reads += 1; return whole; }, enumerable: true });
  assert.throws(() => commandLine(accessor), { code: 'PORT_MISSING', ports: ['hostHash'], port: 'hostHash', member: null }, 'an accessor opt-in');
  assert.equal(reads, 0, 'the accessor opt-in is refused unread');
  assert.doesNotThrow(() => commandLine({ ...base(), hostHash: whole }).dispose());
  assert.deepEqual(org.requests, [], 'nothing is sent');
});

test('the embedding host\'s functions carry the digest only where its ports carry a hash', () => {
  const ports = { url: { parse: (t) => new URL(t) }, clock: { now: () => 0, sleep: async () => {} }, entropy: { uuid: () => crypto.randomUUID() } };
  assert.deepEqual(Object.keys(sdkHostFunctions(ports)), ['parseUrl', 'randomUUID', 'now', 'sleep'], 'no hash, no digest: the SDK keeps its own');
  const withHash = sdkHostFunctions({ ...ports, hash: hashPort() });
  assert.deepEqual(Object.keys(withHash), ['parseUrl', 'randomUUID', 'now', 'sleep', 'sha256']);
  assert.equal(withHash.sha256(Uint8Array.from([0x61, 0x62, 0x63])), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

// A copy of the core whose createDataverseConnection records the `host` each connection is handed ('absent' when there is none).
function recordingCore(core) {
  const hosts = [];
  const copy = {};
  for (const key of Object.keys(core)) copy[key] = core[key];
  copy.createDataverseConnection = (options) => {
    hosts.push(Object.hasOwn(options, 'host') ? options.host : 'absent');
    return core.createDataverseConnection(options);
  };
  return { core: copy, hosts };
}

test('a session is handed the digest only when it opts in with `hostHash`, as a null-prototype record of sha256 alone', async () => {
  const { core: real, node } = H.today();
  const { core, hosts } = recordingCore(real);
  const createMakerSdk = createMakerSdkFactory(core, { parseUrl: (text) => new URL(text) });
  const org = S.viewOrg({ answer: S.NO_CONTENT });
  const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const open = (extra) => createMakerSdk({ workspaceStorage: node.createNodeWorkspaceStorage(makeTempDir('sdk-host-digest-opt-')), instanceUrl: H.ORIGIN, httpClient, ...extra });
  await open({}).initWorkspace();
  await open({ hostHash: undefined }).initWorkspace();
  assert.deepEqual(hosts, ['absent', 'absent'], 'no opt-in, no host: the SDK keeps its own digest');
  hosts.length = 0;
  const sdk = open({ hostHash: hashPort() });
  await sdk.initWorkspace();
  await sdk.fetchArtifact('view', S.A);
  assert.ok(hosts.length > 0 && hosts.every((h) => h !== 'absent'), 'every connection of the opted-in session is handed a host');
  for (const host of hosts) {
    assert.equal(Object.getPrototypeOf(host), null, 'the record has no prototype');
    assert.deepEqual(Reflect.ownKeys(host), ['sha256']);
    assert.ok(Object.isFrozen(host));
  }
});

test('the embedding host\'s adapter loads the digest\'s maker only when its ports carry a hash', () => {
  const adapter = path.join(PLUGIN_ROOT, 'engine', 'transport', 'sdk-host.js');
  const script = `const { sdkHostFunctions } = require(${JSON.stringify(adapter)});
    sdkHostFunctions({ url: { parse: (t) => new URL(t) }, clock: { now: () => 0, sleep: async () => {} }, entropy: { uuid: () => '' } });
    process.stdout.write(JSON.stringify(Object.keys(require.cache).filter((f) => f.endsWith('sdk-host-digest.js'))));`;
  const { spawnSync } = require('node:child_process');
  const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [], 'no hash port: engine/transport/sdk-host-digest.js is not loaded');
});

test('the Node member answers every view the SDK can hand it as the SDK\'s own digest does, and so does the member in a bare V8 realm over the engine\'s plain-JavaScript SHA-256', () => {
  const sdkOwn = sdkOwnDigest();
  const node = sdkHostDigest({ hash: hashPort() }).sha256;
  // The member and the engine's own SHA-256 loaded in a realm with no Node global, the port over that realm's plain-JavaScript digest.
  const support = path.join(PLUGIN_ROOT, 'engine', 'support');
  const files = [path.join(PLUGIN_ROOT, 'engine', 'transport', 'sdk-host-digest.js'), ...fs.readdirSync(support).filter((f) => f.endsWith('.js')).map((f) => path.join(support, f))];
  const realm = loadBare({ files });
  const bareSha256 = realm.load(path.join(support, 'sha256.js')).sha256Hex;
  const bare = realm.exports.sdkHostDigest({ hash: { sha256Hex: bareSha256 } }).sha256;
  for (const [label, bytes] of views()) {
    const own = sdkOwn(bytes);
    assert.equal(engineSha256(bytes), own, `the engine's SHA-256: ${label}`);
    assert.equal(node(bytes), own, `Node: ${label}`);
    assert.equal(bare(vm.runInContext(`new Uint8Array(${JSON.stringify(Array.from(bytes))})`, realm.context)), own, `bare V8: ${label}`);
  }
});

test('the SDK takes the Node member: its known answers pass at bind, and a wrong digest is refused there', () => {
  const { core } = H.today();
  const org = S.viewOrg({ answer: S.NO_CONTENT });
  const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  assert.doesNotThrow(() => core.createDataverseConnection({ instanceUrl: H.ORIGIN, httpClient, host: sdkHostDigest({ hash: hashPort() }) }));
  const wrong = sdkHostDigest({ hash: { sha256Hex: () => '0'.repeat(64) } });
  assert.throws(() => core.createDataverseConnection({ instanceUrl: H.ORIGIN, httpClient, host: wrong }), (e) => e.code === 'INVALID_ARGUMENT' && /\(host\.sha256\)/.test(e.message));
  assert.deepEqual(org.requests, [], 'binding sends nothing');
});

// The scenario, on one factory: every step's answer (or error code and reason), the requests, and the files the workspace holds after
// each step that writes. A fetch time is the one thing two runs cannot share, so ISO times are replaced before comparing.
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
function filesOf(dir) {
  return Object.fromEntries(walk(dir).sort().map((f) => [path.relative(dir, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8').replace(ISO, '<time>')]));
}
const answerOf = async (fn) => {
  try {
    return { ok: await fn() };
  } catch (e) {
    return { error: e && e.code, reason: e && e.reason };
  }
};

async function scenario(createMakerSdk, label, extra = {}) {
  const { node } = H.today();
  const org = S.viewOrg({ answer: S.NO_CONTENT });
  const dir = makeTempDir(`sdk-host-digest-${label}-`);
  const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const open = (where) => createMakerSdk({ workspaceStorage: node.createNodeWorkspaceStorage(where), instanceUrl: H.ORIGIN, httpClient, ...extra });
  const viewFile = (where, id) => path.join(where, 'views', `${id}.json`);
  const dirty = async (sdk) => (await sdk.listArtifacts('view')).map((a) => [a.id, a.isDirty]);
  const steps = {};
  const files = {};
  let sdk = open(dir);
  await sdk.initWorkspace();
  steps.fetchA = await answerOf(async () => (await sdk.fetchArtifact('view', S.A)).name);
  steps.fetchB = await answerOf(async () => (await sdk.fetchArtifact('view', S.B)).name);
  files.fetched = filesOf(dir);
  steps.clean = await answerOf(() => dirty(sdk));
  // The same value written with other whitespace: the raw digest no longer matches, the canonical one does, so A is not dirty.
  const text = fs.readFileSync(viewFile(dir, S.A), 'utf8');
  fs.writeFileSync(viewFile(dir, S.A), JSON.stringify(JSON.parse(text)));
  steps.reformatted = await answerOf(() => dirty(sdk));
  steps.diffReformatted = await answerOf(() => sdk.diffArtifact('view', S.A));
  const edited = JSON.parse(text);
  edited.name = `${edited.name} (edited)`;
  fs.writeFileSync(viewFile(dir, S.A), `${JSON.stringify(edited, null, 2)}\n`);
  steps.edited = await answerOf(() => dirty(sdk));
  steps.refetchRefused = await answerOf(async () => (await sdk.fetchArtifact('view', S.A)).name);
  steps.refetch = await answerOf(async () => (await sdk.fetchArtifact('view', S.A, { overwrite: true })).name);
  files.refetched = filesOf(dir);
  // A stored baseline that no longer matches its recorded raw digest: refused as corrupt, through a fresh session that has not verified it.
  const baselineB = path.join(dir, '.metadata', 'views', `${S.B}.baseline.json`);
  fs.writeFileSync(baselineB, fs.readFileSync(baselineB, 'utf8').replace('Inactive Tasks', 'Inactive Tasks!'));
  sdk = open(dir);
  steps.corrupt = await answerOf(() => dirty(sdk));
  // A legacy workspace (schema 1: the snapshot inside the header, no baseline file) migrated by a fresh session: the SDK writes the
  // baseline and both digests from the legacy snapshot.
  const legacy = makeTempDir(`sdk-host-digest-${label}-legacy-`);
  fs.cpSync(dir, legacy, { recursive: true });
  for (const id of [S.A, S.B]) {
    const metaFile = path.join(legacy, '.metadata', 'views', `${id}.meta.json`);
    const baselineFile = path.join(legacy, '.metadata', 'views', `${id}.baseline.json`);
    const { baselineFormat, baselineRawDigest, baselineCanonicalDigest, ...rest } = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    fs.writeFileSync(metaFile, `${JSON.stringify({ ...rest, snapshot: JSON.parse(fs.readFileSync(id === S.B ? viewFile(legacy, id) : baselineFile, 'utf8')) }, null, 2)}\n`);
    fs.rmSync(baselineFile);
  }
  const manifestFile = path.join(legacy, 'manifest.json');
  const { baselineMigration, ...manifest } = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.writeFileSync(manifestFile, `${JSON.stringify({ ...manifest, schemaVersion: 1 }, null, 2)}\n`);
  steps.legacy = await answerOf(() => dirty(open(legacy)));
  files.migrated = filesOf(legacy);
  return { steps, files, requests: org.requests.map((r) => `${r.method} ${r.path}`) };
}

// The SDK's own digest is plain JavaScript; the Node port's goes through node:crypto. Each hash's message is recorded by its first
// bytes, so the run shows which digest hashed the baselines.
async function recordingNativeDigests(fn) {
  const real = crypto.createHash;
  const prefixes = [];
  crypto.createHash = function createHash(...args) {
    const hash = Reflect.apply(real, this, args);
    let first = true;
    const update = hash.update;
    hash.update = function (chunk, ...rest) {
      if (first && ArrayBuffer.isView(chunk)) prefixes.push(Buffer.from(chunk.buffer, chunk.byteOffset, Math.min(chunk.byteLength, VALUE_PREFIX.length)).toString('latin1'));
      first = false;
      return Reflect.apply(update, this, [chunk, ...rest]);
    };
    return hash;
  };
  try {
    return { result: await fn(), prefixes };
  } finally {
    crypto.createHash = real;
  }
}

test('differential: the apply\'s opted-in host digest stores, reads, compares and migrates baselines exactly as the SDK\'s own digest', async () => {
  // The command line's one factory (scripts/host/sdk-bundle.js) on both sides: opted in as an apply's bases opt in, and not.
  const commandLine = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js')).createMakerSdk;
  const withHost = await recordingNativeDigests(() => scenario(commandLine, 'host', { hostHash: hashPort() }));
  const withOwn = await recordingNativeDigests(() => scenario(commandLine, 'own'));

  const host = withHost.result;
  assert.deepEqual(host.steps.fetchA, { ok: 'Active Tasks' });
  assert.deepEqual(host.steps.clean, { ok: [[S.A, false], [S.B, false]] });
  assert.deepEqual(host.steps.reformatted, { ok: [[S.A, false], [S.B, false]] }, 'a reformatted baseline of the same value is not an edit');
  assert.deepEqual(host.steps.edited, { ok: [[S.A, true], [S.B, false]] });
  assert.equal(host.steps.refetch.ok, 'Active Tasks');
  assert.deepEqual(host.steps.corrupt, { error: 'WORKSPACE_BASELINE_CORRUPT', reason: 'digestMismatch' });
  assert.ok(host.steps.legacy.ok, 'the legacy workspace is migrated');
  assert.match(host.files.migrated[`.metadata/views/${S.A}.meta.json`], /"baselineRawDigest": "sha256:[0-9a-f]{64}"/, 'the migration recorded digests');

  assert.deepEqual(host, withOwn.result, 'the same answers, requests and files with either digest');
  assert.ok(withHost.prefixes.some((p) => p.startsWith(TEXT_PREFIX)), 'the host digest hashed raw baseline text');
  assert.ok(withHost.prefixes.some((p) => p.startsWith(VALUE_PREFIX)), 'the host digest hashed canonical baseline values');
  assert.deepEqual(withOwn.prefixes.filter((p) => p.startsWith(TEXT_PREFIX) || p.startsWith(VALUE_PREFIX)), [], 'with no host record the SDK hashed its baselines itself');
});

// --- A digest that fails after bind ---------------------------------------------------------------------------------------------
// The SDK asks a host digest its four known answers when a connection is bound (none of them a baseline message) and afterwards holds
// each answer only to its form. So a host digest can fail only later, on a baseline message: the SDK then fails the call that asked,
// and these tests reopen the workspace with the SDK's own digest and read what that call left. The Node port does not fail on any
// message the SDK hands it (the last test here); these are what any other host would meet.
const BASELINE_MESSAGE = Buffer.from('cds-workspace-baseline-', 'latin1');
const THREW = { error: 'INVALID_ARGUMENT', message: 'A connection host sha256(bytes) threw, so the workspace digest could not be computed (host.sha256).' };
const BAD_FORM = { error: 'INVALID_ARGUMENT', message: 'A connection host sha256(bytes) must synchronously return the SHA-256 of bytes as 64 lower-case hexadecimal digits (host.sha256).' };
// The real SHA-256 for every message but a baseline's; on a baseline's it throws, answers a promise of the right digest, answers the
// right digest in upper case, or answers 64 zeros (well formed, wrong).
function afterBind(mode) {
  const real = hashPort();
  return {
    sha256Hex(bytes) {
      const right = real.sha256Hex(bytes);
      if (!Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).subarray(0, BASELINE_MESSAGE.length).equals(BASELINE_MESSAGE)) return right;
      if (mode === 'throws') throw new Error('the host digest failed');
      if (mode === 'promise') return Promise.resolve(right);
      if (mode === 'malformed') return right.toUpperCase();
      return '0'.repeat(64);
    },
  };
}
const nativeSha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
// Each committed baseline's recorded digests, and whether the raw one is the true digest of the stored baseline text.
function committedDigests(dir) {
  const meta = path.join(dir, '.metadata', 'views');
  if (!fs.existsSync(meta)) return [];
  return fs.readdirSync(meta).filter((f) => f.endsWith('.meta.json')).sort().map((f) => {
    const { baselineRawDigest: raw, baselineCanonicalDigest: canonical } = JSON.parse(fs.readFileSync(path.join(meta, f), 'utf8'));
    const text = fs.readFileSync(path.join(meta, f.replace('.meta.json', '.baseline.json')), 'utf8');
    return { file: f, raw, canonical, rawIsTrue: raw === `sha256:${nativeSha256(TEXT_PREFIX + text)}` };
  });
}
// A first fetch of view A, or an overwrite of it after the server's copy changed, through a session opted in to `port`; then the
// workspace reopened with the SDK's own digest.
async function fetchThrough(port, stage) {
  const commandLine = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js')).createMakerSdk;
  const { node } = H.today();
  const served = { name: 'Active Tasks' };
  const org = H.scriptedOrg([{ method: 'GET', path: /savedqueries\(/, answer: () => H.json(200, { ...S.VIEWS[S.A], name: served.name }) }]);
  const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const dir = makeTempDir('sdk-host-digest-fails-');
  const open = (extra) => createMakerSdkOn(commandLine, node, dir, httpClient, extra);
  let before = null;
  if (stage === 'overwrite') {
    const good = open({ hostHash: hashPort() });
    await good.initWorkspace();
    await good.fetchArtifact('view', S.A);
    before = { files: filesOf(dir), digests: committedDigests(dir) };
    served.name = 'Active Tasks (changed on the server)';
  }
  const sdk = open({ hostHash: port });
  if (stage === 'first fetch') await sdk.initWorkspace();
  let call;
  try {
    call = { ok: (await sdk.fetchArtifact('view', S.A, stage === 'overwrite' ? { overwrite: true } : undefined)).name };
  } catch (e) {
    call = { error: e.code, message: e.message };
  }
  const reopened = await answerOf(async () => (await open({}).listArtifacts('view')).map((a) => [a.id, a.isDirty]));
  const files = filesOf(dir);
  const changed = before === null ? null : Object.keys(files).filter((f) => files[f] !== before.files[f]);
  return { call, reopened, files: Object.keys(files), changed, before, digests: committedDigests(dir) };
}
const createMakerSdkOn = (factory, node, dir, httpClient, extra) => factory({ workspaceStorage: node.createNodeWorkspaceStorage(dir), instanceUrl: H.ORIGIN, httpClient, ...extra });

test('a digest that fails after bind fails a first fetch, which has written the working view and manifest by then but commits no baseline', async () => {
  for (const mode of ['throws', 'promise', 'malformed']) {
    const r = await fetchThrough(afterBind(mode), 'first fetch');
    assert.deepEqual(r.call, mode === 'throws' ? THREW : BAD_FORM, mode);
    assert.deepEqual(r.files, ['manifest.json', `views/${S.A}.json`], `${mode}: the working view and the manifest, no baseline or metadata`);
    assert.deepEqual(r.digests, [], `${mode}: no baseline digest is committed`);
    assert.deepEqual(r.reopened, { ok: [[S.A, true]] }, `${mode}: reopened, the view is listed as a local change (it has no baseline)`);
  }
});

test('a digest that fails after bind fails an overwrite, which has written the server\'s view, the manifest and the refresh fields by then but keeps the previous baseline and its true digests', async () => {
  for (const mode of ['throws', 'promise', 'malformed']) {
    const r = await fetchThrough(afterBind(mode), 'overwrite');
    assert.deepEqual(r.call, mode === 'throws' ? THREW : BAD_FORM, mode);
    assert.deepEqual(r.changed.sort(), [`.metadata/views/${S.A}.meta.json`, 'manifest.json', `views/${S.A}.json`], `${mode}: what the overwrite had written`);
    assert.deepEqual(r.digests, r.before.digests, `${mode}: the previous baseline's digests are kept`);
    assert.ok(r.digests.every((d) => d.rawIsTrue && /^sha256:[0-9a-f]{64}$/.test(d.canonical)), `${mode}: each committed digest is well formed and true`);
    assert.deepEqual(r.reopened, { ok: [[S.A, true]] }, `${mode}: reopened, the server's view reads as a local change against the previous baseline`);
  }
});

test('after bind the SDK checks only the form of an answer: a digest wrong after its four known answers is stored, and the SDK\'s own digest then reads that baseline as corrupt', async () => {
  const r = await fetchThrough(afterBind('zeros'), 'first fetch');
  assert.deepEqual(r.call, { ok: 'Active Tasks' }, 'the fetch succeeds');
  assert.deepEqual(r.digests.map((d) => d.raw), [`sha256:${'0'.repeat(64)}`], 'the wrong digest is what is stored');
  assert.deepEqual(r.reopened, { error: 'WORKSPACE_BASELINE_CORRUPT', reason: 'digestMismatch' });
});
// The SDK's own digest, the function it runs when no host digest is handed: found in the vendored core by its one error message and
// compiled from the core's source with the core's scope, so a test can ask the SDK itself what it answers (minified names change with
// each SDK build; the message and the function's head do not).
function sdkOwnDigest() {
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'), 'utf8');
  const head = /function ([\w$]+)\(([\w$]+)\)\{let ([\w$]+)=\2\.length;if\(\3>[\w$]+\)throw new RangeError\("sha256Hex: the input is longer than 4294967295 bytes"\)/g;
  const found = [...source.matchAll(head)];
  assert.equal(found.length, 1, 'the SDK\'s own SHA-256 is found once in the vendored core');
  return vm.runInThisContext(`(function (module, exports, require) {\n${source}\n;return ${found[0][1]};\n})`)({ exports: {} }, {}, require);
}

test('the Node port answers every message the SDK can hand it as the SDK\'s own digest does, and never fails on one', async () => {
  const own = sdkOwnDigest();
  assert.equal(own(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'the SDK\'s own digest is SHA-256');
  // Pieces of 7 bytes, so every message crosses the port's piece boundaries as well as SHA-256's 64-byte blocks.
  const node = sdkHostDigest({ hash: hashPort({ chunkBytes: 7 }) }).sha256;
  const texts = ['', 'abc', '{"name":"\u00e9\u6f22\ud83d\ude00"}', 'a lone surrogate \ud800 and \udfff', 'x'.repeat(1 << 20), ...Array.from({ length: 140 }, (_, n) => 'y'.repeat(n))];
  for (const prefix of [TEXT_PREFIX, VALUE_PREFIX]) {
    for (const text of texts) {
      // What the SDK hands its digest: the message encoded afresh as UTF-8 (a lone surrogate as U+FFFD).
      const bytes = new TextEncoder().encode(prefix + text);
      assert.equal(node(bytes), own(bytes), `${JSON.stringify(prefix)} + ${text.length} characters`);
    }
  }
  // Through the SDK: a view whose name has non-ASCII text and a lone surrogate and whose query is a megabyte, fetched, read back and
  // checked, with the port's every answer recorded.
  const commandLine = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js')).createMakerSdk;
  const { node: adapters } = H.today();
  const big = { ...S.VIEWS[S.A], name: 'T\u00e2ches \u6f22\ud83d\ude00 \ud800', description: 'z'.repeat(1 << 20) };
  const run = async (extra) => {
    const org = H.scriptedOrg([{ method: 'GET', path: /savedqueries\(/, answer: () => H.json(200, big) }]);
    const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
    const dir = makeTempDir('sdk-host-digest-inputs-');
    const sdk = createMakerSdkOn(commandLine, adapters, dir, httpClient, extra);
    await sdk.initWorkspace();
    await sdk.fetchArtifact('view', S.A);
    const listed = (await createMakerSdkOn(commandLine, adapters, dir, httpClient, extra).listArtifacts('view')).map((a) => [a.id, a.isDirty]);
    return { listed, files: filesOf(dir) };
  };
  const port = hashPort({ chunkBytes: 7 });
  const answers = [];
  const recording = { sha256Hex(bytes) { try { const a = port.sha256Hex(bytes); answers.push(a); return a; } catch (e) { answers.push(e); throw e; } } };
  const withPort = await run({ hostHash: recording });
  assert.ok(answers.length >= 4, 'the port answered the baselines\' digests');
  assert.ok(answers.every((a) => typeof a === 'string' && /^[0-9a-f]{64}$/.test(a)), 'every answer is a digest; none threw');
  assert.deepEqual(withPort, await run({}), 'the same files and the same clean read with the SDK\'s own digest');
  assert.deepEqual(withPort.listed, [[S.A, false]]);
});
test('every view listed as one the SDK can hand its digest is answered by the Node member exactly as the SDK\'s own digest answers it', () => {
  const own = sdkOwnDigest();
  const node = sdkHostDigest({ hash: hashPort() }).sha256;
  for (const [label, bytes] of views()) assert.equal(node(bytes), own(bytes), label);
});

test('a view whose buffer was transferred away is the Node port\'s own convention, not the SDK\'s: the SDK\'s own digest throws on it, the port answers the empty message', () => {
  const own = sdkOwnDigest();
  assert.throws(() => own(detachedView()), TypeError, 'the SDK\'s own digest cannot read a detached view');
  assert.equal(sdkHostDigest({ hash: hashPort() }).sha256(detachedView()), own(new Uint8Array(0)), 'the port answers it as the empty message, by its own convention');
});