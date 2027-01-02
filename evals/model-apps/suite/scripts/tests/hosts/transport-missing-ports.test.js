'use strict'; // @test area=hosts layer=unit kind=behaviour
// Every pure half split from a Node binding refuses a port it was not handed — by name, as a TypeError whose code is PORT_MISSING
// (engine/support/required-ports.js) — BEFORE it does anything through the ports it was handed. Each case below hands one module its
// whole port set with one port (or one method of a port) taken away, every remaining port recording what it is asked, and finds the
// refusal and an empty record: no folder listed or made, no token read, no SDK loaded, no flags file read. Before the check, these
// answered [] or null, or read a token and then failed on the missing transport, or made a folder and left it behind.

const test = require('node:test');
const assert = require('node:assert/strict');

const { requirePorts, PORT_MISSING } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');
const wcm = require('../../../../../../plugins/model-apps/engine/transport/workspace-configuration-memory.js');
const retryPolicy = require('../../../../../../plugins/model-apps/engine/transport/retry-policy.js');
const { createPowerAppsServiceClient } = require('../../../../../../plugins/model-apps/engine/transport/power-apps-service-client.js');
const { withThrowawaySdk } = require('../../../../../../plugins/model-apps/engine/transport/throwaway-sdk.js');
const { createSdkFirst } = require('../../../../../../plugins/model-apps/engine/transport/sdk-first.js');
const featureFlags = require('../../../../../../plugins/model-apps/engine/contract/feature-flags.js');
const { resolveInteractionMode } = require('../../../../../../plugins/model-apps/engine/contract/interaction-mode.js');
const { HTTP_RETRY_AFTER } = require('../../../../../../plugins/model-apps/engine/transport/http-client.js');

const ENV = 'https://contoso.crm.dynamics.com';

// A port set whose every method records its call in `io` (and does what a test needs it to, harmlessly).
function recording() {
  const io = [];
  const note = (name, answer) => (...args) => { io.push(name); return typeof answer === 'function' ? answer(...args) : answer; };
  return {
    io,
    files: () => ({ readdirEntries: note('files.readdirEntries', []) }),
    url: () => ({ parse: note('url.parse', null) }),
    scratch: () => ({ make: note('scratch.make', '/scratch/x'), remove: note('scratch.remove') }),
    loadMakerSdk: () => note('loadMakerSdk', { createMakerSdk: () => ({}), createNodeWorkspaceStorage: () => ({}) }),
    createAzHttpClient: () => note('createAzHttpClient', {}),
    auth: () => ({
      getAuthTokenAsync: note('auth.getAuthTokenAsync', 'token'),
      getPowerAppsTokenAsync: note('auth.getPowerAppsTokenAsync', 'token'),
      powerAppsTokenFailureMessage: note('auth.powerAppsTokenFailureMessage', 'no token'),
    }),
    deps: () => ({ getToken: note('deps.getToken', 'token'), tokenFailureMessage: note('deps.tokenFailureMessage', 'no token'), request: note('deps.request', { statusCode: 200, body: '{}' }) }),
    env: () => ({}),
    readFlags: () => note('readFlags', {}),
  };
}

// Each port the module takes, and each method of it, taken away in turn: the whole port with `undefined`, a method by a port without it.
function withoutEach(full) {
  const variants = [];
  for (const [name, port] of Object.entries(full)) {
    variants.push({ missing: name, ports: { ...full, [name]: undefined } });
    if (port && typeof port === 'object') {
      for (const method of Object.keys(port)) {
        const { [method]: _gone, ...rest } = port;
        variants.push({ missing: `${name}.${method}`, ports: { ...full, [name]: rest } });
      }
    }
  }
  return variants;
}

const refusedFor = (missing) => (err) => {
  assert.ok(err instanceof TypeError, String(err));
  assert.equal(err.code, PORT_MISSING);
  assert.ok(err.ports.some((p) => p === missing || p.startsWith(`${missing}.`)), `${err.ports} names ${missing}`);
  return true;
};

test('required-ports: a getter that throws reads as absent, a port that is itself a function is checked as one, and nothing is called', () => {
  const calls = [];
  const port = { get make() { throw new Error('unreadable'); }, remove: () => calls.push('remove') };
  assert.throws(() => requirePorts('probe', { scratch: port, load: 'not a function' }, { scratch: ['make', 'remove'], load: null }), (err) => {
    assert.deepEqual(err.ports, ['scratch.make', 'load']);
    assert.match(err.message, /^probe: the host must supply scratch\.make, load$/);
    return true;
  });
  assert.throws(() => requirePorts('probe', undefined, { env: [] }), (err) => err.code === PORT_MISSING && err.ports[0] === 'env');
  assert.deepEqual(calls, []);
});

test('required-ports: a port that must be a plain object is refused as a function or an array', () => {
  for (const env of [() => ({}), [], ['A=1']]) {
    assert.throws(() => requirePorts('probe', { env }, { env: [] }), (err) => err.code === PORT_MISSING && err.ports.join() === 'env', String(env));
  }
  assert.doesNotThrow(() => requirePorts('probe', { env: {} }, { env: [] }));
  assert.doesNotThrow(() => requirePorts('probe', { env: Object.create(null) }, { env: [] }));
});

test('workspace-configuration-memory: both listings refuse a missing files port before naming a folder', () => {
  for (const listing of ['legacyCopyFolders', 'legacyConfigurationArtifacts']) {
    for (const files of [undefined, {}]) {
      const r = recording();
      const storage = { pathFor: (key) => { r.io.push('storage.pathFor'); return `/${key.join('/')}`; } };
      assert.throws(() => wcm[listing](storage, files), refusedFor('files'), listing);
      assert.deepEqual(r.io, [], listing);
    }
  }
});

test('retry-policy: publishLockRefusalOf refuses a missing url port rather than answering null for a lock-refused publish', () => {
  // A web resource written and not confirmed, whose cause is the publish the customization lock answered 429 (the build's longer wait).
  const lockRefused = Object.assign(new Error('publish refused'), {
    name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 429, url: `${ENV}/api/data/v9.2/PublishXml`,
    cause: { error: { code: '0x80071151' }, [HTTP_RETRY_AFTER]: { askedMs: 5000, notBefore: 10000 } },
  });
  const failure = Object.assign(new Error('unverified'), { code: 'WEB_RESOURCE_UNVERIFIED', id: 'wr-1', cause: lockRefused });
  for (const url of [undefined, {}]) {
    assert.throws(() => retryPolicy.publishLockRefusalOf(failure, url), refusedFor('url'));
  }
});

test('power-apps-service-client: a missing dep or url port is refused when the client is made, before any token is read', () => {
  for (const { missing, ports } of withoutEach({ deps: recording().deps(), url: recording().url() })) {
    const r = recording();
    const deps = ports.deps && Object.fromEntries(Object.entries(ports.deps).map(([k, f]) => [k, (...a) => { r.io.push(k); return f(...a); }]));
    assert.throws(() => createPowerAppsServiceClient(deps, { url: ports.url }), refusedFor(missing), missing);
    assert.deepEqual(r.io, [], missing);
  }
  // A ports object whose url getter throws reads as no url port: the same typed refusal, not the getter's own error.
  const r = recording();
  const throwing = { get url() { throw new Error('getter-boom'); } };
  assert.throws(() => createPowerAppsServiceClient(r.deps(), throwing), refusedFor('url'));
  assert.deepEqual(r.io, []);
});

test('throwaway-sdk: a missing port is refused before the folder is made, so none is made or left behind', async () => {
  const r = recording();
  const full = { scratch: r.scratch(), loadMakerSdk: r.loadMakerSdk(), createAzHttpClient: r.createAzHttpClient() };
  for (const { missing, ports } of withoutEach(full)) {
    r.io.length = 0;
    let ran = false;
    await assert.rejects(withThrowawaySdk({ env: ENV, prefix: 'probe-' }, async () => { ran = true; }, ports), refusedFor(missing), missing);
    assert.deepEqual(r.io, [], missing);
    assert.equal(ran, false, missing);
  }
});

test('sdk-first: a missing port is refused when the API is made — no preflight token read, no folder, no SDK', () => {
  const r = recording();
  const full = { url: r.url(), auth: r.auth(), createAzHttpClient: r.createAzHttpClient(), scratch: r.scratch(), loadMakerSdk: r.loadMakerSdk() };
  for (const { missing, ports } of withoutEach(full)) {
    r.io.length = 0;
    assert.throws(() => createSdkFirst(ports), refusedFor(missing), missing);
    assert.deepEqual(r.io, [], missing);
  }
});

test('feature-flags: isEnabled and describe refuse a missing env or readFlags port before the flags file is read', () => {
  const r = recording();
  for (const { missing, ports } of withoutEach({ env: r.env(), readFlags: r.readFlags() })) {
    r.io.length = 0;
    assert.throws(() => featureFlags.isEnabled('dataverse-operations', {}, ports), refusedFor(missing), `isEnabled ${missing}`);
    assert.throws(() => featureFlags.describe({}, ports), refusedFor(missing), `describe ${missing}`);
    assert.deepEqual(r.io, [], missing);
  }
});

test('interaction-mode: a missing environment is refused, not read as an empty one (which would answer attended)', () => {
  assert.throws(() => resolveInteractionMode({ argv: [] }), refusedFor('env'));
  assert.throws(() => resolveInteractionMode(), refusedFor('env'));
  assert.deepEqual(resolveInteractionMode({ argv: [], env: { POWER_PLATFORM_SKILLS_NONINTERACTIVE: '1' } }).interactive, false);
});
