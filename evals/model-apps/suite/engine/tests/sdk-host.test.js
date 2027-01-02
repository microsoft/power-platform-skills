'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The SDK's four host functions made from engine ports (engine/transport/sdk-host.js): each reaches its port and answers in the shape
// the SDK's connection binding checks, the SDK's stop signal ends a wait through the clock's cancel port, a missing port is refused by
// name when the functions are made, and a native run composed with the maker an embedding host's engine is given (engine/index.js
// passes sdkHostFunctions to the internal factory; engine/native-views.js hands them to the SDK) reaches the host's ports through
// them, not through a global of its host — while one composed without it, as the command line's is, hands the SDK nothing. The
// command line's own routes are held to that in a process of their own (scripts/tests/hosts/cli-sdk-defaults.test.js); the golden oracles
// over its builds and downloads hold it to the SDK's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sdkHostFunctions } = require('../../../../../plugins/model-apps/engine/transport/sdk-host.js');
const { takeUrl, contractParse } = require('../../../../../plugins/model-apps/engine/ports/url.js');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const UUID = '00000000-0000-4000-8000-0000000000a1';
const TARGET = 'https://contoso.crm.dynamics.com';

// A clock port that records each wait and ends it only when its cancel port is told, or when the test ends it.
function recordingClock() {
  const waits = [];
  return {
    waits,
    now: () => 1234,
    sleep: (ms, { cancel }) => new Promise((resolve) => {
      const wait = { ms, ended: false, end: () => { wait.ended = true; resolve('ended'); } };
      waits.push(wait);
      wait.unsubscribe = cancel.subscribe(() => { wait.cancelled = true; wait.end(); });
    }),
  };
}
const portsOf = (clock = recordingClock(), parse = nodeUrlFacts) => ({ url: { parse }, clock, entropy: { uuid: () => UUID } });

test('each function reaches its port and answers what the SDK reads', () => {
  const host = sdkHostFunctions(portsOf());
  assert.equal(Object.isFrozen(host), true);
  assert.deepEqual(Object.keys(host).sort(), ['now', 'parseUrl', 'randomUUID', 'sleep']);
  assert.equal(host.now(), 1234);
  assert.equal(host.randomUUID(), UUID);
  assert.deepEqual(host.parseUrl('https://Contoso.crm.dynamics.com:443/api?x=1'), { protocol: 'https:', host: 'contoso.crm.dynamics.com', origin: TARGET });
  assert.deepEqual(host.parseUrl('http://contoso.example:8080/'), { protocol: 'http:', host: 'contoso.example:8080', origin: 'http://contoso.example:8080' });
  // No URL is undefined, the SDK's own "not a URL"; a parse that throws throws through, which the SDK reads as no URL too.
  assert.equal(host.parseUrl('not a url'), undefined);
  const refusing = sdkHostFunctions(portsOf(undefined, () => { throw new Error('outside the grammar'); }));
  assert.throws(() => refusing.parseUrl('https://bücher.example/'), /outside the grammar/);
  // An answer outside the facts contract is the port's fault, never a URL.
  const lying = sdkHostFunctions(portsOf(undefined, () => ({ protocol: 'https:' })));
  assert.throws(() => lying.parseUrl(TARGET));
});

test('now() answers only a time a Date holds: a clock beyond ±8.64e15 ms is refused, never clamped', () => {
  // The SDK refuses a now() beyond the range of a Date; the clock port admits any finite number. The edge is answered as it is.
  for (const t of [8.64e15, -8.64e15, 0, 1234.5]) assert.equal(sdkHostFunctions(portsOf({ ...recordingClock(), now: () => t })).now(), t);
  // Beyond it, and what is no time at all, the function refuses: a clamped time would be one the clock never said, stamped as true.
  for (const t of [8.64e15 + 1, -8.64e15 - 1, Number.MAX_VALUE, Number.POSITIVE_INFINITY, Number.NaN, '1234', undefined]) {
    assert.throws(() => sdkHostFunctions(portsOf({ ...recordingClock(), now: () => t })).now(), (e) => e.code === 'SUPPORT_BAD_TIME', String(t));
  }
});

test('a wait is the clock\'s, any delay it would refuse is run at once, and it resolves with nothing', async () => {
  const clock = recordingClock();
  const host = sdkHostFunctions(portsOf(clock));
  for (const [ms, handed] of [[25, 25], [0, 0], [-5, 0], [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0], ['10', 0], [undefined, 0]]) {
    const waiting = host.sleep(ms);
    const wait = clock.waits.at(-1);
    assert.equal(wait.ms, handed, String(ms));
    wait.end();
    assert.equal(await waiting, undefined);
  }
});

test('the SDK\'s stop signal ends a wait: one aborted before it at once, one aborted during it once, and its listener is removed', async () => {
  const clock = recordingClock();
  const host = sdkHostFunctions(portsOf(clock));

  const before = new AbortController();
  before.abort();
  assert.equal(await host.sleep(1000, before.signal), undefined);
  assert.equal(clock.waits.at(-1).cancelled, true);

  const during = new AbortController();
  const waiting = host.sleep(1000, during.signal);
  const wait = clock.waits.at(-1);
  assert.equal(wait.ended, false);
  during.abort();
  assert.equal(await waiting, undefined);
  assert.equal(wait.cancelled, true);

  // A signal that fires its listener twice still tells the wait once; a wait that ends on its own takes its listener off the signal.
  let told = 0;
  const signal = { aborted: false, listeners: new Set(), addEventListener(type, fn) { this.listeners.add(fn); }, removeEventListener(type, fn) { this.listeners.delete(fn); } };
  const twice = sdkHostFunctions(portsOf({ now: () => 0, sleep: (ms, { cancel }) => { cancel.subscribe(() => { told += 1; }); return Promise.resolve(); } }));
  await twice.sleep(5, signal);
  for (const fn of [...signal.listeners]) { fn(); fn(); }
  assert.equal(told, 1);
  signal.listeners.clear();
  const ended = host.sleep(5, signal);
  const own = clock.waits.at(-1);
  assert.equal(signal.listeners.size, 1);
  own.unsubscribe();
  own.end();
  await ended;
  assert.equal(signal.listeners.size, 0);
});

test('a missing port, or one without a method used, is refused by name when the functions are made', () => {
  const full = portsOf();
  assert.throws(() => sdkHostFunctions({ ...full, url: {} }), (e) => e.code === 'PORT_MISSING' && e.ports.join() === 'url.parse');
  assert.throws(() => sdkHostFunctions({ url: full.url }), (e) => e.code === 'PORT_MISSING' && e.ports.join() === 'clock.now,clock.sleep,entropy.uuid');
  assert.throws(() => sdkHostFunctions(undefined), (e) => e.code === 'PORT_MISSING');
});

// Each port call made by the SDK through these functions: a call whose stack passes through sdk-host.js.
function spyThroughHost(port, names, seen) {
  return Object.freeze({ ...port, ...Object.fromEntries(names.map((name) => [name, (...args) => {
    if (/[\\/]engine[\\/]transport[\\/]sdk-host\.js/.test(new Error().stack)) seen.push(`${name} ${args.length ? JSON.stringify(args[0]) : ''}`.trim());
    return port[name](...args);
  }])) });
}

// A read opened with the native views directly, ADMITTED UNDER THE LOCAL PROFILE (admitNative's third argument): the hosting profile
// keeps app.read's cell closed, so no run can be admitted under it. What is tested is the composition — the maker handed or not —
// which is the same under either profile. `seen` gets each port call made through the adapter (spyThroughHost).
async function readOpened(sdkHost) {
  require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
  const core = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
  const appRead = require('../../../../../plugins/model-apps/engine/operations/app-read.js');
  const { admitNative, openNative } = require('../../../../../plugins/model-apps/engine/native-views.js');
  const host = createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: {} }, staging: {} });
  const seen = [];
  const ports = {
    ...host.ports,
    url: spyThroughHost(host.ports.url, ['parse'], seen),
    clock: spyThroughHost(host.ports.clock, ['now', 'sleep'], seen),
    entropy: spyThroughHost(host.ports.entropy, ['uuid', 'bytes'], seen),
    sdk: Object.freeze({ core, attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) }),
  };
  const invocation = { ports, target: TARGET, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, app: { uniqueName: 'contoso_app' } };
  const admitted = admitNative(appRead, invocation, 'local');
  assert.ok(admitted.native, JSON.stringify(admitted));
  const { ports: views } = openNative({
    op: appRead, native: admitted.native, input: { app: 'contoso_app' }, scope: { note() {} },
    parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {}, ...(sdkHost ? { sdkHost } : {}),
  });
  const outcome = await views.session.read((_sessions, _themes, bind) => bind({ uniqueName: 'contoso_app' }));
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  return seen;
}

test('a read composed with an embedding host\'s maker (admitted under the local profile) hands the SDK the host\'s own ports: it parses the instance URL and stamps its times through them', async () => {
  const seen = await readOpened(sdkHostFunctions);
  assert.ok(seen.includes(`parse ${JSON.stringify(TARGET)}`), seen.join(' | '));
  assert.ok(seen.includes('now'), seen.join(' | '));
});

test('a read composed without the maker, as the command line\'s is, hands the SDK no host functions: no port is reached through them', async () => {
  assert.deepEqual(await readOpened(null), []);
});

// WHEN THE TWO MODULES LOAD, through the public entry with operation records loaded lazily: each case is a process of its own, so
// require.cache is what that process loaded. With a parser of the host's own, the entry, construction, the batch preflight
// (checkedOperation), a refusal of an unknown name and describe() load neither the adapter nor the engine's parser; createEngineUrl()
// loads the parser and the UTF-8 support it reads, and no operation's file and not the adapter; and an embedding host's teardown plan
// (app.teardown.plan, admitted under the LOCAL profile: the hosting profile keeps its cell closed) loads the adapter, hands each SDK
// connection all four host functions, and still does not load the engine's parser. The command line's routes load neither
// (scripts/tests/hosts/cli-sdk-defaults.test.js).
const LOADS = `
const path = require('node:path');
const fs = require('node:fs');
const PLUGIN = ${JSON.stringify(path.resolve(__dirname, '../../../../../plugins/model-apps'))};
const HELPERS = ${JSON.stringify(path.resolve(__dirname, '../../scripts/tests/helpers'))};
const rel = (f) => path.relative(PLUGIN, f).split(path.sep).join('/');
const loadedAll = () => Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN + path.sep)).map(rel);
const TWO = ['engine/transport/sdk-host.js', 'engine/support/url-parse.js'];
const loaded = () => loadedAll().filter((f) => TWO.includes(f));
const steps = [];
const step = (name, extra = {}) => steps.push({ name, loaded: loaded(), ...extra });
(async () => {
  if (process.env.CASE === 'host-parser') {
    const { nodeUrlFacts } = require(${JSON.stringify(path.resolve(__dirname, 'helpers/node-url-facts.js'))});
    const entry = require(path.join(PLUGIN, 'engine', 'index.js'));
    step('entry');
    const engine = entry.createEngine({}, { profile: 'hosting', services: { url: { parse: nodeUrlFacts }, facts: { pluginVersion: '2.25.0' } } });
    step('construction');
    step('checkedOperation', { answer: String(entry.checkedOperation('app.teardown.plan')) });
    const refused = await engine.run({ op: 'no.such.operation', input: {} });
    step('refusal', { ok: refused.ok });
    step('describe', { profile: engine.describe().profile.name });
  } else if (process.env.CASE === 'engine-url') {
    const entry = require(path.join(PLUGIN, 'engine', 'index.js'));
    const before = new Set(loadedAll());
    const port = entry.createEngineUrl();
    step('createEngineUrl', { added: loadedAll().filter((f) => !before.has(f)).sort(), keys: Object.keys(port), frozen: Object.isFrozen(port) });
  } else {
    // The SDK core's exports are getters, so the core is put back in the module cache as a plain copy whose
    // createDataverseConnection records what each connection is handed (helpers/cli-sdk-host-probe.js does the same).
    require(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.node.cjs'));
    const corePath = require.resolve(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.core.cjs'));
    const core = require(corePath);
    const connections = [];
    const copy = {};
    for (const key of Object.keys(core)) copy[key] = core[key];
    copy.createDataverseConnection = (options) => {
      const host = options && options.host;
      connections.push(host ? Object.keys(host).filter((k) => typeof host[k] === 'function').sort().join() : 'absent');
      return core.createDataverseConnection(options);
    };
    require.cache[corePath].exports = copy;
    const { recordPlan, runPlanInNode } = require(path.join(HELPERS, 'teardown-plan-replay.js'));
    const { hostAnswering } = require(path.join(HELPERS, 'app-read-replay.js'));
    const rec = await recordPlan('pages', { root: fs.mkdtempSync(path.join(process.env.ROOT, 'plan-')) });
    step('command line plan recorded', { connections: connections.splice(0).length });
    const { answer } = await runPlanInNode(hostAnswering(rec.sent), rec);
    step('embedding host plan', { ok: answer.ok && answer.result.ok, connections: [...new Set(connections)] });
  }
  // To a file, not stdout: the command line's plan, recorded in this process, writes to stdout too.
  fs.writeFileSync(process.env.OUT, JSON.stringify(steps));
})().catch((err) => { process.stderr.write(String(err && err.stack || err)); process.exitCode = 1; });
`;

test('a host with its own parser loads neither module until a native run opens; createEngineUrl() loads the parser and no operation file; a native teardown plan loads the adapter, not the parser', () => {
  const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
  const root = makeTempDir('sdk-host-loads-');
  const loads = (CASE) => {
    const out = path.join(root, `${CASE}.json`);
    const r = spawnSync(process.execPath, ['-e', LOADS], {
      cwd: root, encoding: 'utf8', timeout: 120000,
      env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', CASE, ROOT: root, OUT: out },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  assert.deepEqual(loads('host-parser'), [
    { name: 'entry', loaded: [] },
    { name: 'construction', loaded: [] },
    { name: 'checkedOperation', loaded: [], answer: 'true' },
    { name: 'refusal', loaded: [], ok: false },
    { name: 'describe', loaded: [], profile: 'hosting' },
  ]);
  assert.deepEqual(loads('engine-url'), [
    { name: 'createEngineUrl', loaded: ['engine/support/url-parse.js'], added: ['engine/support/url-parse.js', 'engine/support/utf8.js'], keys: ['parse'], frozen: true },
  ]);
  const [recorded, embedded] = loads('plan');
  assert.deepEqual(recorded.loaded, [], 'the command line\'s plan, recorded first, loads neither');
  assert.ok(recorded.connections > 0, 'the command line\'s plan opens SDK connections');
  assert.deepEqual(embedded, { name: 'embedding host plan', loaded: ['engine/transport/sdk-host.js'], ok: true, connections: ['now,parseUrl,randomUUID,sleep'] });
});
