'use strict'; // @test area=hosts layer=unit kind=behaviour
// The shared Node ports factory (scripts/host/node/ports.js) as its callers see it: which keys it hands out and in what order, that
// a set of ports keeps each port it gave, which reads it makes when a port is called rather than when it is made (tests replace
// the clock, the entropy and the scrub), and how its two options change the file and lock ports. The bindings that take their scratch
// folder from the Node host keep their exports, in order.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');

const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');

test('the factory hands out its keys in one order, a fresh frozen set per call, and the same port on every read of a set', () => {
  const a = nodePorts();
  const b = nodePorts();
  assert.deepEqual(Object.keys(a), ['clock', 'entropy', 'url', 'hash', 'redact', 'files', 'locks', 'utf8', 'hostBytes']);
  assert.ok(Object.isFrozen(a) && a !== b);
  for (const key of Object.keys(a)) {
    assert.equal(a[key], a[key], `${key}: one port per set`);
    assert.notEqual(a[key], b[key], `${key}: each set makes its own`);
    assert.ok(Object.isFrozen(a[key]), `${key} is frozen`);
  }
  assert.deepEqual({ ...a }, Object.fromEntries(Object.keys(a).map((k) => [k, a[k]])), 'a spread copies the same ports');
});

test('the languages key is in a set only when the caller hands in its reads, last, and a read that is not a function is refused by the call', () => {
  const languageReads = { load: () => ({}), request: async () => null };
  const set = nodePorts({ languageReads });
  assert.deepEqual(Object.keys(set), ['clock', 'entropy', 'url', 'hash', 'redact', 'files', 'locks', 'utf8', 'hostBytes', 'languages']);
  assert.equal(set.languages, set.languages);
  assert.deepEqual(Object.keys(set.languages), ['orgLanguageCode', 'provisionedLanguages']);
  assert.equal('languages' in nodePorts(), false);
  assert.throws(() => nodePorts({ languageReads: { request: languageReads.request } }), { name: 'TypeError', message: /hand in the loader/ });
  assert.throws(() => nodePorts({ languageReads: { load: languageReads.load } }), { name: 'TypeError', message: /hand in the request/ });
  assert.throws(() => nodePorts({ languageReads: null }), TypeError);
});

test('the clock, the entropy and the scrub are looked up when they are called, not when the ports are made', (t) => {
  const ports = nodePorts();
  t.mock.method(Date, 'now', () => 1234);
  assert.equal(ports.clock.now(), 1234);
  t.mock.method(crypto, 'randomUUID', () => 'stubbed-id');
  assert.equal(ports.entropy.uuid(), 'stubbed-id');
  assert.throws(() => ports.entropy.bytes(-1), { name: 'TypeError', message: 'entropy.bytes: n is a whole number, 0 or more' });
  assert.equal(ports.entropy.bytes(3).length, 3);
  const redaction = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  t.mock.method(redaction, 'redactOutput', (text) => `scrubbed:${text}`);
  assert.equal(ports.redact.text('x'), 'scrubbed:x');
  assert.equal(ports.hash.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.deepEqual({ ...ports.url.parse('https://contoso.crm.dynamics.com/x') }.host, 'contoso.crm.dynamics.com');
});

test('beside a caller\'s own fs the files port reads through it and the locks port refuses; null is taken as given', () => {
  const seen = [];
  const own = { readFileSync: (file, enc) => { seen.push([file, enc]); return 'text'; } };
  const ports = nodePorts({ fs: own });
  assert.equal(ports.files.readText('a.json'), 'text');
  assert.deepEqual(seen, [['a.json', 'utf8']]);
  assert.throws(() => ports.locks.takeRecordLock('r', 'r.lock', {}), { name: 'TypeError', code: 'PORT_UNSUPPORTED' });
  assert.throws(() => nodePorts({ fs: null }).files.readText('a.json'), { name: 'TypeError', message: "Cannot read properties of null (reading 'readFileSync')" });
  assert.equal(typeof nodePorts({ leaseHelpersNow: true }).locks.takeRecordLock, 'function');
});

test('the bindings that make a throwaway folder keep their exports, in order', () => {
  assert.deepEqual(Object.keys(require('../../../../../../plugins/model-apps/scripts/host/throwaway-sdk.js')), ['withThrowawaySdk']);
  assert.deepEqual(Object.keys(require('../../../../../../plugins/model-apps/scripts/host/sdk-first.js')), ['sdkFirst', 'connectivity', 'connectivityRefusal', 'connectivityCloudOf',
    'connectivityRouteRefusal', 'connectivityPreflight', 'powerAppsPreflight', 'CONNECTIVITY_REFUSALS']);
});

// What a process has loaded of the plugin, plugin-relative, after each step of `steps` (run in a child process of its own, so no other
// test's requires are in its module cache).
function loadedAfter(steps) {
  const { spawnSync } = require('node:child_process');
  const plugin = path.resolve(PLUGIN_ROOT);
  const script = `
    const path = require('node:path');
    const plugin = ${JSON.stringify(plugin)};
    const loaded = () => Object.keys(require.cache).map((f) => path.relative(plugin, f).split(path.sep).join('/')).filter((f) => !f.startsWith('..')).sort();
    const out = [];
    ${steps.map((s) => `${s}; out.push(loaded());`).join('\n')}
    process.stdout.write(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: plugin, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the factory is lazy per key: requiring it or making a set loads no adapter, and reading a key loads that key\'s adapter only', () => {
  const [required, made, url, files] = loadedAfter([
    "const { nodePorts } = require('./scripts/host/node/ports.js')",
    'const ports = nodePorts()',
    'ports.url.parse("https://contoso.crm.dynamics.com")',
    'ports.files.join("a", "b")',
  ]);
  assert.deepEqual(required, ['scripts/host/node/ports.js']);
  assert.deepEqual(made, required);
  assert.deepEqual(url.filter((f) => !made.includes(f)), ['scripts/host/node/ports/url.js', 'scripts/host/node/url.js']);
  assert.deepEqual(files.filter((f) => !url.includes(f)), ['scripts/host/node/ports/files.js', 'scripts/host/node/state-files.js']);
});

test('one key\'s module loads its adapter and nothing of the factory; the scratch folder code loads when a folder is made', () => {
  const [port] = loadedAfter(["require('./scripts/host/node/ports/scratch.js').scratchPort()"]);
  assert.deepEqual(port, ['scripts/host/node/ports/scratch.js', 'scripts/host/node/scratch.js']);
});

// The locks key takes `leaseHelpersNow` under the name the factory takes it: the lease helpers (host/apply-snapshot-store.js) are
// taken in the call that asks for them, at first use otherwise, and never beside a caller's own fs.
test('the locks key and the factory take the lease helpers in the call only when leaseHelpersNow asks, under one option name', () => {
  const store = 'scripts/host/apply-snapshot-store.js';
  const loadsStore = (call) => loadedAfter([call]).at(-1).includes(store);
  assert.equal(loadsStore("require('./scripts/host/node/ports/locks.js').locksPort()"), false);
  assert.equal(loadsStore("require('./scripts/host/node/ports/locks.js').locksPort({ leaseHelpersNow: true })"), true);
  assert.equal(loadsStore("require('./scripts/host/node/ports/locks.js').locksPort({ fs: {}, leaseHelpersNow: true })"), false);
  assert.equal(loadsStore("require('./scripts/host/node/ports.js').nodePorts().locks"), false);
  assert.equal(loadsStore("require('./scripts/host/node/ports.js').nodePorts({ leaseHelpersNow: true })"), true);
  assert.equal(loadsStore("require('./scripts/host/node/ports.js').nodePorts({ fs: {}, leaseHelpersNow: true }).locks"), false);
});